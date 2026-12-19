from datetime import date, datetime, timedelta
from unittest import TestCase
from unittest.mock import patch

from dhan_live import Live
from displacement import daily_reference, displacement_fields
from market import IST


class DisplacementTests(TestCase):
    day = date(2026, 12, 18)

    def bars(self, ranges):
        dates = [self.day - timedelta(days=index) for index in range(len(ranges))]
        return dict(timestamp=[datetime.combine(day, datetime.min.time(), IST).timestamp() for day in dates],
                    high=[100 + value / 2 for value in ranges],
                    low=[100 - value / 2 for value in ranges], close=[100] * len(ranges))

    def test_baseline_uses_twenty_most_recent_completed_daily_candles(self):
        bars = self.bars([90] + [2] * 19 + [4, 30])
        (adr, sessions), prior = daily_reference({key: list(reversed(values)) for key, values in bars.items()},
                                                  self.day, self.day - timedelta(days=1))
        self.assertAlmostEqual(adr, 2.1)
        self.assertEqual(sessions, 20)
        self.assertEqual(prior, 100)

    def test_minimum_history_and_two_percent_fallback(self):
        prior = self.day - timedelta(days=1)
        self.assertEqual(daily_reference(self.bars([90] + [4] * 14), self.day, prior), ((None, 14), 100))
        (adr, sessions), _ = daily_reference(self.bars([90] + [4] * 15), self.day, prior)
        self.assertEqual((adr, sessions), (4, 15))
        self.assertEqual(displacement_fields(104, 100, (adr, sessions))['displacement'], 1)
        result = displacement_fields(96, 100, (None, 14))
        self.assertEqual((result['displacement'], result['adr20'], result['adr20Fallback']), (-2, 2, True))
        self.assertEqual(displacement_fields(105, None), {})

    def test_publish_reuses_baseline_and_repairs_an_unverified_previous_close(self):
        live = Live()
        live.day = self.day
        key = ('NSE_EQ', 11)
        live.master[key] = dict(id='D:NSE_EQ:11', symbol='FIRST', exchangeSegment='NSE_EQ', securityId=11)
        live.quotes[key] = dict(price=103.5, open=100, tradeTime=int(datetime(2026, 12, 18, 14, tzinfo=IST).timestamp()))
        with patch.object(live, 'history_request', return_value=self.bars([90] + [1.4] * 20)) as request:
            live.refresh_adr(self.day)
            live.refresh_adr(self.day)
            live.publish()
            row = live.data['advances'][0]
            self.assertEqual(row['displacement'], 2.5)
            self.assertFalse(row['adr20Fallback'])
            self.assertEqual(row['pct'], 3.5)
            self.assertEqual(row['previousCloseSource'], 'historicalClose')
            self.assertEqual(live.stock(*key)['pct'], row['pct'])
            request.assert_called_once()
            self.assertEqual(request.call_args.args[1]['toDate'], self.day.isoformat())

            live.day += timedelta(days=1)
            live.publish()
            self.assertTrue(live.data['otherStocks'][0]['adr20Fallback'])
            self.assertIsNone(live.data['otherStocks'][0]['pct'])
            live.refresh_adr(live.day)
            self.assertEqual(request.call_count, 2)
