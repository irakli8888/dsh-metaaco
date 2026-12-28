"""Materialize unique v3 routes with the minimum predicted SSGS makespan."""
import importlib.util
import json
import sys
from pathlib import Path

source = Path(__file__).with_name('node-forecast-search-v1.py')
module = importlib.util.spec_from_file_location('reference_search', source)
reference = importlib.util.module_from_spec(module)
module.loader.exec_module(reference)
from metaaco_dag import validate_problem
from vendor.rcpsp.core import RcpspInstance, SerialScheduleGenerator, validate_schedule

spec=json.loads(Path(sys.argv[1]).read_text())
routes, build, raw, rejected=reference.capture_routes(spec)
out=[]
evaluations=0
for identity,row in routes:
    problem,cost=build(row['choices'])
    if cost>spec['budgetMicrounits']:
        continue
    problem=validate_problem(problem)
    tasks=problem['plan']['tasks']
    ids=[t['id'] for t in tasks]
    index={name:i for i,name in enumerate(ids)}
    predecessors=[[index[parent] for parent in task['dependsOn']] for task in tasks]
    successors=[[] for _ in tasks]
    for job,parents in enumerate(predecessors):
        for parent in parents:
            successors[parent].append(job)
    instance=RcpspInstance(len(ids),1,[problem['durationEstimatesSeconds'][name] for name in ids],
                           [[t['slots']] for t in tasks],[problem['plan']['resources']['agentSlots']],successors,predecessors)
    best=None
    for order in row['orders']:
        priority=[index[name] for name in order]
        schedule=SerialScheduleGenerator().generate(instance,priority)
        validate_schedule(instance,schedule)
        dispatch=tuple(ids[j] for j in sorted(priority,key=lambda j:schedule.start_times[j]))
        value=(schedule.makespan,dispatch)
        if best is None or value<best:
            best=value
        evaluations+=1
    task_map={t['id']:t for t in tasks}
    plan={**problem['plan'],'tasks':[task_map[name] for name in best[1]]}
    out.append({'identity':identity,'plan':plan,'costMicrounits':cost,'wallTimeMs':best[0]*1000})
assert len(out)==2268 and evaluations==32076
print(json.dumps({'schemaVersion':1,'rawAssignments':raw,'rejectedAssignments':rejected,
                  'uniqueRoutes':len(out),'routePriorityEvaluations':evaluations,'routes':out}))
