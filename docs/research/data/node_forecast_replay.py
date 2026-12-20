"""Replay historical node forecasts without LLM calls or Bank mutation."""
import argparse
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
from statistics import mean

PRIOR_COUNT = 3
TIME_PRIOR_MS = 10000


class ForecastHistory:
    def __init__(self, relative=False):
        self.relative = relative
        self.values = defaultdict(list)

    def forecast(self, observations):
        forecasts = []
        for key, prior, _ in observations:
            past = self.values.get(key, [])
            baseline = 1 if self.relative else prior
            prediction = (PRIOR_COUNT * baseline + sum(past)) / (PRIOR_COUNT + len(past))
            forecasts.append((prediction * prior if self.relative else prediction, len(past)))
        return forecasts

    def update(self, observations):
        for key, prior, actual in observations:
            if prior <= 0 or actual < 0:
                raise ValueError('Expected positive prior and nonnegative measurement')
            self.values[key].append(actual / prior if self.relative else actual)


def call_role(call, sequence, intervals):
    matches = {interval['key'] for interval in intervals
               if interval['start'] < sequence < interval['end']
               and interval['key'][1:] == (call['provider'], call['model'])}
    return next(iter(matches)) if len(matches) == 1 else None


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def read_json(path):
    return json.loads(path.read_bytes())


def role(skill):
    return 'component' if skill.startswith('implement-') else skill


def fixed_cost(description, pricing):
    rates = pricing['rates']
    numerator = (len(description.encode('utf-8')) + 1024) * rates['inputTokens'] + 4096 * rates['outputTokens']
    return (numerator + 999999) // 1000000


def source_observations(archive, reference):
    """Extract only measurements with explicit DAG state and defensible role attribution."""
    for name, expected in reference['evidenceSha256'].items():
        if digest(archive / name) != expected:
            raise ValueError(f'Historical evidence hash mismatch: {name}')
    manifest = read_json(archive / 'manifest.json')
    descriptions = {t['request']['taskId']: t['request']['description'] for t in manifest['tasks']}
    events = defaultdict(list)
    with (archive / 'bank-export.jsonl').open() as stream:
        for line in stream:
            record = json.loads(line)
            if record['type'] == 'event':
                events[record['value']['attemptId']].append(record['value'])
    history = read_json(archive / 'summary.json')['rows']
    if [r['attemptId'] for r in history] != [r['attemptId'] for r in reference['rows']]:
        raise ValueError('Attempt order differs from published reference')
    total_calls = total_spent = 0
    attempts = []
    for row in history:
        attempt = row['attemptId']
        decision = read_json(archive / 'decisions' / f'{attempt}.json')
        keys = {skill: (role(skill), provider, model) for skill, provider, model, _ in decision['route']}
        timeline = sorted(events[attempt], key=lambda event: event['sequence'])
        starts, intervals, time_rows, cost_rows, omitted = {}, [], [], [], []
        for event in timeline:
            if event['kind'] != 'dag-task-v1':
                continue
            node = event['payload']
            skill, state = node['id'], node['state']
            if state == 'running':
                starts[skill] = event['sequence']
                continue
            if skill in starts:
                intervals.append({'key': keys[skill], 'start': starts[skill], 'end': event['sequence']})
            if skill in starts and state in ('completed', 'failed') and node['wallTimeMs'] is not None:
                time_rows.append({'key': keys[skill], 'id': skill, 'state': state,
                                  'fixed': TIME_PRIOR_MS, 'actual': node['wallTimeMs']})
            else:
                omitted.append({'metric': 'time', 'id': skill, 'reason': state})
        if len(time_rows) + sum(o['metric'] == 'time' for o in omitted) != len(keys):
            raise ValueError(f'Missing terminal DAG evidence: {attempt}')
        costs = 0
        calls = 0
        for event in timeline:
            if event['kind'] != 'metrics-v1' or event['payload']['data']['type'] != 'call':
                continue
            call = event['payload']['data']['record']
            calls += 1
            actual = call['calculatedCost']['microunits']
            if actual is not None:
                costs += actual
            key = call_role(call, event['sequence'], intervals)
            if call['status'] != 'completed' or actual is None or key is None:
                omitted.append({'metric': 'cost', 'id': call['callId'],
                                'reason': 'unknown-cost-or-status' if actual is None or call['status'] != 'completed'
                                else 'unresolved-role'})
                continue
            cost_rows.append({'key': key, 'id': call['callId'], 'state': call['status'],
                              'fixed': fixed_cost(descriptions[row['taskId']], call['pricing']), 'actual': actual})
        if calls != row['modelCalls'] or costs != row['costs'][0]['microunits']:
            raise ValueError(f'Historical cost/call coverage mismatch: {attempt}')
        total_calls += calls
        total_spent += costs
        attempts.append({'attemptId': attempt, 'taskId': row['taskId'], 'seed': row['seed'], 'round': row['round'],
                         'state': row['state'], 'timeMs': time_rows, 'costMicrounits': cost_rows, 'omitted': omitted})
    if total_calls != reference['counts']['modelCalls'] or total_spent != reference['spentMicrounits']:
        raise ValueError('Published totals differ from historical evidence')
    return attempts


def evaluate(attempts):
    histories = {}
    for attempt in attempts:
        for metric in ('timeMs', 'costMicrounits'):
            history = histories.setdefault((attempt['seed'], metric), ForecastHistory(relative=metric == 'costMicrounits'))
            observations = [(r['key'], r['fixed'], r['actual']) for r in attempt[metric]]
            for record, (prediction, count) in zip(attempt[metric], history.forecast(observations)):
                record['adaptive'] = prediction
                record['priorObservations'] = count
            history.update(observations)
    return attempts


def scores(rows):
    def errors(field):
        diffs = [row[field] - row['actual'] for row in rows]
        return {'mae': mean(map(abs, diffs)), 'meanError': mean(diffs)} if diffs else {'mae': None, 'meanError': None}
    return {'n': len(rows), 'withPast': sum(r['priorObservations'] > 0 for r in rows),
            'fixed': errors('fixed'), 'adaptive': errors('adaptive')}


def summarize(attempts):
    out = {}
    for metric in ('timeMs', 'costMicrounits'):
        rows = [row for attempt in attempts for row in attempt[metric]]
        out[metric] = {'all': scores(rows), 'withPast': scores([r for r in rows if r['priorObservations']]),
                       'bySeed': {str(seed): scores([r for a in attempts if a['seed'] == seed for r in a[metric]])
                                  for seed in sorted({a['seed'] for a in attempts})},
                       'byRound': {str(n): scores([r for a in attempts if a['round'] == n for r in a[metric]])
                                   for n in sorted({a['round'] for a in attempts})}}
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    reference_path = Path(__file__).with_name('multitask-training-v1-summary.json')
    reference = read_json(reference_path)
    attempts = evaluate(source_observations(args.archive, reference))
    result = {'schemaVersion': 1, 'protocol': 'node-forecast-replay-v1', 'paidCalls': 0,
              'referenceSha256': digest(reference_path), 'sourceCommit': reference['sourceCommit'],
              'bankExportSha256': reference['evidenceSha256']['bank-export.jsonl'],
              'priorCount': PRIOR_COUNT, 'attempts': attempts, 'coverage': {
                  'attempts': len(attempts), 'states': dict(Counter(a['state'] for a in attempts)),
                  'nodeStates': dict(Counter(r['state'] for a in attempts for r in a['timeMs'])),
                  'omitted': dict(Counter(f"{r['metric']}/{r['reason']}" for a in attempts for r in a['omitted']))},
              'metrics': summarize(attempts)}
    with args.out.open('x') as stream:
        json.dump(result, stream, indent=2, ensure_ascii=False, allow_nan=False)
        stream.write('\n')
    print(json.dumps({'coverage': result['coverage'], 'metrics': result['metrics']}, indent=2))


if __name__ == '__main__':
    main()
