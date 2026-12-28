"""Check the analysis-only reference priority enumeration."""
import importlib.util
from pathlib import Path
import unittest

module_path = Path(__file__).resolve().parents[1] / 'docs/research/data/node-forecast-search-v1.py'
spec = importlib.util.spec_from_file_location('node_forecast_search', module_path)
study = importlib.util.module_from_spec(spec)
spec.loader.exec_module(study)


class ReferencePriorityTests(unittest.TestCase):
    def test_diamond_enumerates_both_and_only_precedence_feasible_orders(self):
        tasks = [{'id': 'a', 'dependsOn': []}, {'id': 'b', 'dependsOn': ['a']},
                 {'id': 'c', 'dependsOn': ['a']}, {'id': 'd', 'dependsOn': ['b', 'c']}]
        self.assertEqual(list(study.topological_orders(tasks)),
                         [('a', 'b', 'c', 'd'), ('a', 'c', 'b', 'd')])

    def test_priority_order_preserves_inactive_choice_values(self):
        choices = {'layout': 'components', 'a': 'a/0', 'b': 'b/1', 'skip': 'skip/0'}
        ordered = study.ordered_choices(choices, ('b', 'a'))
        self.assertEqual(list(ordered), ['b', 'a', 'layout', 'skip'])
        self.assertEqual(ordered, choices)
