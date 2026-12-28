"""Exact post-A diagnostic using the production decoder and score callback."""
import argparse
from collections import Counter
import importlib.util
import json
import sys
import time
from pathlib import Path

source = Path(__file__).with_name('node-forecast-search-v1.py')
module_spec = importlib.util.spec_from_file_location('reference_search', source)
reference = importlib.util.module_from_spec(module_spec)
module_spec.loader.exec_module(reference)
skill_decisions = reference.skill_decisions


def quality_rank(identity, evidence):
    data = evidence.get(identity)
    return (data['successes'] + 1) * 1000 // (data['attempts'] + 2) if data else 500


def key_from_json(route):
    return tuple((node, provider, model, tuple(parents)) for node, provider, model, parents in route)


def frontier(routes):
    """Nondominated forecast time/cost pairs inside one quality rank."""
    grouped = {}
    for row in routes:
        pair = (row['makespanSeconds'], row['costMicrounits'])
        group = grouped.setdefault(pair, {'makespanSeconds': pair[0], 'costMicrounits': pair[1],
                                          'count': 0, 'representativeRoute': row['route']})
        group['count'] += 1
    result = []
    best_cost = float('inf')
    for (_, cost), row in sorted(grouped.items()):
        if cost < best_cost:
            result.append(row)
            best_cost = cost
    return result


def sweep(spec, quality_evidence, recorded):
    routes, _, raw, rejected = reference.capture_routes(spec)
    evidence = {key_from_json(row['route']): row for row in quality_evidence}
    evaluated_routes = []
    schedule_evaluations = 0
    original = skill_decisions.search_decisions

    def exact(_groups, evaluate, **_options):
        nonlocal schedule_evaluations
        best = winner = None
        for identity, row in routes:
            route_best = None
            for order in row['orders']:
                choices = reference.ordered_choices(row['choices'], order)
                score = evaluate(choices)
                schedule_evaluations += 1
                if score is None:
                    continue
                if route_best is None or score < route_best:
                    route_best = score
                if best is None or score < best:
                    best, winner = score, choices
            if route_best is not None:
                rank = quality_rank(identity, evidence)
                makespan = route_best - (1000 - rank) * 86401
                assert 0 < makespan < 86401
                evaluated_routes.append({'route': identity, 'score': route_best, 'qualityRank': rank,
                                         'makespanSeconds': makespan, 'costMicrounits': row['cost']})
        assert winner is not None
        return {'choices': winner, 'score': best, 'evaluations': schedule_evaluations}

    started = time.perf_counter()
    try:
        skill_decisions.search_decisions = exact
        result = skill_decisions.plan_skill_graph(spec['skills'], spec['resources'], spec['budgetMicrounits'],
                                                  component_design_required=True, ensure_feasible_start=True,
                                                  quality_evidence=quality_evidence, seed=7)
    finally:
        skill_decisions.search_decisions = original
    assert len(routes) == 2268 and schedule_evaluations == 32076
    assert schedule_evaluations == sum(len(row['orders']) for _, row in routes)
    max_rank = max(row['qualityRank'] for row in evaluated_routes)
    highest_rank_routes = [row for row in evaluated_routes if row['qualityRank'] == max_rank]
    exact_score = min(row['score'] for row in evaluated_routes)
    assert exact_score == result['score']
    assert all(row['score'] >= exact_score and row['initialization']['score'] >= exact_score for row in recorded)
    return {
        'catalogHash': spec['inputHash'], 'rawAssignments': raw, 'structurallyRejectedAssignments': rejected,
        'uniqueRoutes': len(routes), 'routePriorityEvaluations': schedule_evaluations,
        'feasibleRoutes': len(evaluated_routes), 'overBudgetRoutes': len(routes) - len(evaluated_routes),
        'minForecastRouteCostMicrounits': min(row['cost'] for _, row in routes),
        'maxForecastRouteCostMicrounits': max(row['cost'] for _, row in routes),
        'highestQualityRank': max_rank,
        'qualityRanks': dict(Counter(row['qualityRank'] for row in evaluated_routes)),
        'highestRankRoutes': len(highest_rank_routes),
        'highestRankPareto': frontier(highest_rank_routes),
        'allRouteParetoIgnoringQuality': frontier(evaluated_routes),
        'exact': {'score': exact_score, 'makespanSeconds': result['makespanSeconds'],
                  'costMicrounits': result['estimatedCostMicrounits'], 'route': reference.route_identity(result['problem'])},
        'metaacoOptimalCount': sum(row['score'] == exact_score for row in recorded),
        'initializationOptimalCount': sum(row['initialization']['score'] == exact_score for row in recorded),
        'solverSeeds': [row['solverSeed'] for row in recorded],
        'wallSeconds': time.perf_counter() - started,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input', type=Path)
    parser.add_argument('b0', type=Path)
    parser.add_argument('b0q', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--limit', type=int)
    args = parser.parse_args()
    spec = json.loads(args.input.read_text())
    reports = {'empty': json.loads(args.b0.read_text()), 'known': json.loads(args.b0q.read_text())}
    cases = [(key, catalog, scope) for key, catalog in spec['catalogs'].items() for scope in reports]
    results = {}
    for key, catalog, scope in cases[:args.limit]:
        evidence = catalog['qualityEvidence'] if scope == 'known' else []
        report = reports[scope]
        assert report['auditHash'] == spec['auditHash']
        recorded = [row for row in report['rows'] if row['historySeed'] == catalog['historySeed']
                    and row['arm'] == catalog['arm']]
        assert len(recorded) == 5 and all(row['inputHash'] == catalog['inputHash'] for row in recorded)
        result = sweep(catalog, evidence, recorded)
        results[key + '/' + scope] = result
        print(key, scope, 'exact', result['exact']['makespanSeconds'], 'Pareto', len(result['highestRankPareto']),
              'MetaACO optimal', result['metaacoOptimalCount'], 'initialization optimal',
              result['initializationOptimalCount'], flush=True)
    artifact = {'schemaVersion': 1, 'protocol': 'webhook-forecast-b0p-v1', 'paidCalls': 0,
                'auditHash': spec['auditHash'],
                'replayHashes': {key: report['artifactHash'] for key, report in reports.items()},
                'results': results}
    with args.out.open('x') as out:
        json.dump(artifact, out, indent=2)
        out.write('\n')


if __name__ == '__main__':
    main()
