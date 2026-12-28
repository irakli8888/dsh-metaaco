"""Compare the existing MetaACO callback against exact and random local search."""
import itertools
import json
import random
import sys
import time
from pathlib import Path

root = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root / 'python'))
import skill_decisions

SEEDS = [7, 11, 19, 23, 31]
BUDGET = 100


def route_identity(problem):
    return tuple(sorted((t['id'], t['model']['provider'], t['model']['model'], tuple(sorted(t['dependsOn'])))
                        for t in problem['plan']['tasks']))


def topological_orders(tasks):
    dependencies = {task['id']: set(task['dependsOn']) for task in tasks}

    def visit(order, pending):
        if not pending:
            yield tuple(order)
            return
        for ready in sorted(node for node, parents in pending.items() if not parents):
            residual = {node: parents - {ready} for node, parents in pending.items() if node != ready}
            yield from visit(order + [ready], residual)

    yield from visit([], dependencies)


def ordered_choices(choices, order):
    return {**{node: choices[node] for node in order}, **{key: value for key, value in choices.items() if key not in order}}


def call_planner(spec, seed):
    return skill_decisions.plan_skill_graph(spec['skills'], spec['resources'], spec['budgetMicrounits'],
                                           component_design_required=True, ensure_feasible_start=True, seed=seed)


def capture_routes(spec):
    routes = {}
    raw = rejected = 0
    original = skill_decisions.search_workflow

    def capture(groups, build, _budget, **_options):
        nonlocal raw, rejected
        for values in itertools.product(*groups.values()):
            raw += 1
            choices = dict(zip(groups, values))
            candidate = build(choices)
            if candidate is None:
                rejected += 1
                continue
            problem, cost = candidate
            identity = route_identity(problem)
            if identity in routes:
                prior = routes[identity]
                assert cost == prior['cost']
                assert problem['durationEstimatesSeconds'] == prior['durations']
                continue
            routes[identity] = {'choices': choices, 'orders': list(topological_orders(problem['plan']['tasks'])),
                                'cost': cost, 'durations': problem['durationEstimatesSeconds']}
        # Retain the exact build callback for identifying the solver's trace.
        return {'build': build}

    try:
        skill_decisions.search_workflow = capture
        captured = call_planner(spec, SEEDS[0])
    finally:
        skill_decisions.search_workflow = original
    return [(key, routes[key]) for key in sorted(routes)], captured['build'], raw, rejected


def reference_or_random(spec, routes, seed, mode):
    original = skill_decisions.search_decisions
    visited = set()
    feasible_visits = 0

    def evaluate_search(_groups, evaluate, **_options):
        nonlocal feasible_visits
        if mode == 'exact':
            samples = ((identity, row, order) for identity, row in routes for order in row['orders'])
        else:
            rng = random.Random(seed)

            def random_samples():
                for _ in range(BUDGET):
                    identity, row = rng.choice(routes)
                    yield identity, row, rng.choice(row['orders'])

            samples = random_samples()
        count = 0
        best, winner = None, None
        for identity, row, order in samples:
            choices = ordered_choices(row['choices'], order)
            score = evaluate(choices)
            count += 1
            visited.add(identity)
            if score is not None:
                feasible_visits += 1
                if best is None or score < best:
                    best, winner = score, choices
        if winner is None:
            raise ValueError('No feasible reference/random candidate')
        return {'choices': winner, 'score': best, 'evaluations': count}

    started = time.perf_counter()
    try:
        skill_decisions.search_decisions = evaluate_search
        result = call_planner(spec, seed)
    finally:
        skill_decisions.search_decisions = original
    return result_row(result, seed, len(visited), feasible_visits, time.perf_counter() - started)


def result_row(result, seed, unique, feasible, wall_seconds):
    return {'seed': seed, 'score': result['score'], 'makespanSeconds': result['makespanSeconds'],
            'estimatedCostMicrounits': result['estimatedCostMicrounits'],
            'localEvaluations': result['evaluations'], 'uniqueRoutesVisited': unique,
            'feasibleEvaluations': feasible, 'solverWallSeconds': wall_seconds,
            'route': route_identity(result['problem'])}


def metaaco(spec, build, seed):
    started = time.perf_counter()
    result = call_planner(spec, seed)
    duration = time.perf_counter() - started
    trace = result['trace']['evaluations']
    visited = set()
    for row in trace:
        candidate = build(row['choices'])
        if candidate is not None:
            visited.add(route_identity(candidate[0]))
    assert result['evaluations'] <= BUDGET and len(trace) == result['evaluations']
    return result_row(result, seed, len(visited), sum(row['rejected'] is None for row in trace), duration)


def compare(spec):
    started = time.perf_counter()
    routes, build, raw, rejected = capture_routes(spec)
    enumeration_time = time.perf_counter() - started
    assert len(routes) == 2268
    reference = reference_or_random(spec, routes, SEEDS[0], 'exact')
    assert reference['localEvaluations'] == sum(len(r['orders']) for _, r in routes)
    methods = {'metaaco': [metaaco(spec, build, seed) for seed in SEEDS],
               'random': [reference_or_random(spec, routes, seed, 'random') for seed in SEEDS]}
    for rows in methods.values():
        for row in rows:
            assert row['score'] >= reference['score']
            row['scoreGap'] = row['score'] - reference['score']
            row['makespanGapSeconds'] = row['makespanSeconds'] - reference['makespanSeconds']
    return {'rawAssignments': raw, 'structurallyRejectedAssignments': rejected, 'uniqueRoutes': len(routes),
            'routePriorityEvaluations': reference['localEvaluations'],
            'catalogEnumerationWallSeconds': enumeration_time, 'reference': reference, 'methods': methods}


def main(path):
    spec = json.loads(Path(path).read_text())
    results = {name: compare(catalog) for name, catalog in spec['catalogs'].items()}
    print(json.dumps({'schemaVersion': 1, 'paidCalls': 0, 'seeds': SEEDS, 'localEvaluationBudget': BUDGET,
                      'taskId': spec['taskId'], 'priorArtifactHash': spec['priorArtifactHash'],
                      'catalogHash': spec['catalogHash'], 'results': results}, indent=2))


if __name__ == '__main__':
    main(sys.argv[1])
