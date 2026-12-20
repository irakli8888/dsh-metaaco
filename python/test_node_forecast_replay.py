"""Offline scientific replay regression tests; no provider or Bank writes."""
import importlib.util
from pathlib import Path
import unittest

MODULE = Path(__file__).resolve().parents[1] / 'docs/research/data/node_forecast_replay.py'
spec = importlib.util.spec_from_file_location('node_forecast_replay', MODULE)
replay = importlib.util.module_from_spec(spec)
spec.loader.exec_module(replay)


class ForecastReplayTests(unittest.TestCase):
    def test_weighted_prior_and_attempt_cutoff(self):
        key = ('implement', 'deepseek', 'flash')
        other = ('review', 'deepseek', 'flash')
        history = replay.ForecastHistory()
        observations = [(key, 10000, 14000), (key, 10000, 16000), (other, 10000, 1000)]
        self.assertEqual(history.forecast(observations), [(10000, 0)] * 3)
        history.update(observations)
        self.assertEqual(history.forecast([(key, 10000, 1), (other, 10000, 1)]),
                         [(12000, 2), (7750, 1)])
        self.assertEqual(replay.ForecastHistory().forecast([(key, 10000, 1)]), [(10000, 0)])

    def test_cost_ratio_scales_to_new_task_prior(self):
        key = ('component', 'deepseek', 'pro')
        history = replay.ForecastHistory(relative=True)
        history.update([(key, 1000, 2000), (key, 2000, 4000)])
        self.assertEqual(history.forecast([(key, 5000, 0)]), [(7000, 2)])

    def test_call_role_attribution_rejects_different_active_roles(self):
        def interval(role):
            return {'key': (role, 'deepseek', 'flash'), 'start': 1, 'end': 8}
        call = {'provider': 'deepseek', 'model': 'flash'}
        self.assertEqual(replay.call_role(call, 4, [interval('component'), interval('component')]),
                         ('component', 'deepseek', 'flash'))
        self.assertIsNone(replay.call_role(call, 4, [interval('component'), interval('write-tests')]))
        self.assertIsNone(replay.call_role(call, 9, [interval('component')]))
