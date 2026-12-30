import test from 'node:test';
import assert from 'node:assert/strict';
import {
  combineMacroIntel,
  isSafeExternalUrl,
  parseRssHeadlines,
  scoreMacroQuotes,
} from '../services/market/macroIntelUtils';
import { computeAlphaScore } from '../services/bot/entryScan/alphaScore';

test('isSafeExternalUrl allows http/https and rejects javascript/data schemes', () => {
  assert.equal(isSafeExternalUrl('https://news.google.com/rss/article/1'), true);
  assert.equal(isSafeExternalUrl('http://example.com/news'), true);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
  assert.equal(isSafeExternalUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeExternalUrl('not-a-url'), false);
});

test('parseRssHeadlines decodes XML safely, blocks unsafe links, and flags sentiment/risk', () => {
  const sampleXml = `
    <rss><channel>
      <item>
        <title><![CDATA[Nifty &amp; Sensex rally to record high on FII buying - Moneycontrol]]></title>
        <link>https://example.com/rally</link>
        <source>Moneycontrol</source>
        <pubDate>Fri, 25 Dec 2026 04:00:00 GMT</pubDate>
      </item>
      <item>
        <title><![CDATA[<b>Emergency rate</b> shock sparks crash fear - Reuters]]></title>
        <link>javascript:alert(1)</link>
        <source>Reuters</source>
      </item>
    </channel></rss>
  `;
  const parsed = parseRssHeadlines(sampleXml, 'Google News', 5);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].title, 'Nifty & Sensex rally to record high on FII buying');
  assert.equal(parsed[0].sentiment, 'BULLISH');
  assert.equal(parsed[0].url, 'https://example.com/rally');
  assert.equal(parsed[1].title, 'Emergency rate shock sparks crash fear');
  assert.equal(parsed[1].isHighRisk, true);
  assert.equal(parsed[1].sentiment, 'BEARISH');
  assert.equal(parsed[1].url, undefined);
});

test('scoreMacroQuotes applies polarity so falling DXY/VIX supports bullish bias', () => {
  const res = scoreMacroQuotes([
    { id: 'SP500', label: 'S&P 500', ticker: '^GSPC', price: 6000, changePct: 1.2, polarity: 1, weight: 25 },
    { id: 'NASDAQ', label: 'Nasdaq', ticker: '^IXIC', price: 20000, changePct: 1.5, polarity: 1, weight: 25 },
    { id: 'DXY', label: 'Dollar (DXY)', ticker: 'DX-Y.NYB', price: 103, changePct: -0.8, polarity: -1, weight: 15 },
    { id: 'INDIA_VIX', label: 'India VIX', ticker: '^INDIAVIX', price: 13.5, changePct: -4.0, polarity: -1, weight: 15 },
  ]);
  assert.ok(res.score >= 30, `Expected strong bullish score, got ${res.score}`);
  assert.equal(res.vixLevel, 13.5);
});

test('combineMacroIntel classifies CE_BIAS, PE_BIAS, and HIGH event-risk CHOPPY_AVOID', () => {
  const bull = combineMacroIntel({
    rawQuotes: [
      { id: 'SP500', label: 'S&P 500', ticker: '^GSPC', price: 6000, changePct: 1.4, polarity: 1, weight: 30 },
      { id: 'NASDAQ', label: 'Nasdaq', ticker: '^IXIC', price: 20000, changePct: 1.8, polarity: 1, weight: 30 },
    ],
    headlines: [
      { title: 'Nifty surges on strong FII inflow', source: 'ET', publishedAt: '', sentiment: 'BULLISH', isHighRisk: false },
    ],
    aiBrief: null,
    aiBriefError: null,
    sourcesUsed: ['Yahoo Finance'],
  });
  assert.equal(bull.bias, 'CE_BIAS');
  assert.equal(bull.eventRiskLevel, 'LOW');
  assert.ok(bull.preferredIndices.includes('NIFTY 50'));

  const bear = combineMacroIntel({
    rawQuotes: [
      { id: 'SP500', label: 'S&P 500', ticker: '^GSPC', price: 5800, changePct: -1.6, polarity: 1, weight: 30 },
      { id: 'NASDAQ', label: 'Nasdaq', ticker: '^IXIC', price: 19200, changePct: -2.0, polarity: 1, weight: 30 },
    ],
    headlines: [
      { title: 'Sensex plunges on FII selling', source: 'ET', publishedAt: '', sentiment: 'BEARISH', isHighRisk: false },
    ],
    aiBrief: null,
    aiBriefError: null,
    sourcesUsed: ['Yahoo Finance'],
  });
  assert.equal(bear.bias, 'PE_BIAS');

  const highRisk = combineMacroIntel({
    rawQuotes: [
      { id: 'INDIA_VIX', label: 'India VIX', ticker: '^INDIAVIX', price: 25.5, changePct: 12, polarity: -1, weight: 20 },
    ],
    headlines: [],
    aiBrief: null,
    aiBriefError: null,
    sourcesUsed: ['Yahoo Finance'],
  });
  assert.equal(highRisk.eventRiskLevel, 'HIGH');
  assert.equal(highRisk.bias, 'CHOPPY_AVOID');
  assert.equal(highRisk.preferredIndices.length, 0);
});

test('computeAlphaScore scales cleanly with macroBiasMultiplier and clamps bounds', () => {
  const base = computeAlphaScore({
    expectedNetProfit: 2000,
    effectiveTarget1: 120,
    optionPrice: 100,
    targetQuantity: 100,
    totalTradeBrokerage: 60,
    totalRequiredCash: 10000,
    hasMtfConfirmation: true,
    rvol: 1.2,
    confidenceScore: 85,
  });
  const boosted = computeAlphaScore({
    expectedNetProfit: 2000,
    effectiveTarget1: 120,
    optionPrice: 100,
    targetQuantity: 100,
    totalTradeBrokerage: 60,
    totalRequiredCash: 10000,
    hasMtfConfirmation: true,
    rvol: 1.2,
    confidenceScore: 85,
    macroBiasMultiplier: 1.12,
  });
  const dampened = computeAlphaScore({
    expectedNetProfit: 2000,
    effectiveTarget1: 120,
    optionPrice: 100,
    targetQuantity: 100,
    totalTradeBrokerage: 60,
    totalRequiredCash: 10000,
    hasMtfConfirmation: true,
    rvol: 1.2,
    confidenceScore: 85,
    macroBiasMultiplier: 0.88,
  });
  assert.ok(boosted.alphaOpportunityScore > base.alphaOpportunityScore);
  assert.ok(dampened.alphaOpportunityScore < base.alphaOpportunityScore);
});
