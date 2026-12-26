const test = require('node:test');
const assert = require('node:assert/strict');
const { formatOvers, calcRunRate, runsToBucket, computeInningsStats } = require('../src/scorecard');
const { verifyNumbersAgainstFacts } = require('../src/ai');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('../src/auth');

test('formatOvers counts only legal deliveries', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(1), '0.1');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(13), '2.1');
});

test('calcRunRate handles zero legal balls and normal overs', () => {
  assert.equal(calcRunRate(0, 0), '0.00');
  assert.equal(calcRunRate(5, 0), '0.00'); // e.g. only wides bowled
  assert.equal(calcRunRate(9, 6), '9.00');
  assert.equal(calcRunRate(10, 4), '15.00');
});

test('runsToBucket maps runs into exact prediction buckets', () => {
  assert.equal(runsToBucket(0), '0-5');
  assert.equal(runsToBucket(5), '0-5');
  assert.equal(runsToBucket(6), '6-10');
  assert.equal(runsToBucket(10), '6-10');
  assert.equal(runsToBucket(11), '11+');
  assert.equal(runsToBucket(24), '11+');
});

test('computeInningsStats excludes wides/no-balls from overs and batter balls faced (WD)', () => {
  const balls = [
    { seq: 1, overIndex: 0, isLegal: true, batter: 'Rohit', nonStriker: 'Gill', bowler: 'Starc', runsBatter: 4, extras: 0, extraType: null, totalRuns: 4, isWicket: false, label: '4' },
    { seq: 2, overIndex: 0, isLegal: false, batter: 'Rohit', nonStriker: 'Gill', bowler: 'Starc', runsBatter: 0, extras: 1, extraType: 'WD', totalRuns: 1, isWicket: false, label: 'WD' },
    { seq: 3, overIndex: 0, isLegal: false, batter: 'Rohit', nonStriker: 'Gill', bowler: 'Starc', runsBatter: 0, extras: 1, extraType: 'NB', totalRuns: 1, isWicket: false, label: 'NB' },
    { seq: 4, overIndex: 0, isLegal: true, batter: 'Rohit', nonStriker: 'Gill', bowler: 'Starc', runsBatter: 0, extras: 0, extraType: null, totalRuns: 0, isWicket: true, wicketKind: 'bowled', dismissedBatter: 'Rohit', label: 'W' },
  ];

  const stats = computeInningsStats(balls, 'IND', 'AUS', 6);
  assert.equal(stats.runs, 6);
  assert.equal(stats.wickets, 1);
  assert.equal(stats.legalBalls, 2);
  assert.equal(stats.overs, '0.2');
  assert.equal(stats.extras.total, 2);
  assert.equal(stats.extras.wides, 1);
  assert.equal(stats.extras.noBalls, 1);
  assert.equal(stats.runRate, '18.00');
  const rohit = stats.batters.find((b) => b.name === 'Rohit');
  assert.equal(rohit.runs, 4);
  assert.equal(rohit.balls, 3); // Wide does not count as ball faced, legal + NB do
  assert.equal(rohit.out, true);
});

test('password hashing uses salted scrypt and verifies correctly', () => {
  const hash1 = hashPassword('supersecret');
  const hash2 = hashPassword('supersecret');
  assert.notEqual(hash1, hash2); // unique random salt per user
  assert.equal(verifyPassword('supersecret', hash1), true);
  assert.equal(verifyPassword('wrongpass', hash1), false);
});

test('JWT signing, verification, and tamper rejection', () => {
  const token = signToken({ sub: 42, role: 'fan' }, 60);
  const payload = verifyToken(token);
  assert.equal(payload.sub, 42);
  assert.equal(payload.role, 'fan');
  // Tampered signature must fail
  assert.equal(verifyToken(`${token}x`), null);
  // Expired token must fail
  const expired = signToken({ sub: 42, role: 'fan' }, -10);
  assert.equal(verifyToken(expired), null);
});

test('verifyNumbersAgainstFacts blocks hallucinated numbers', () => {
  const facts = { topBatter: { name: 'Virat Kohli', runs: 34, balls: 19, strikeRate: '178.9' } };
  assert.equal(verifyNumbersAgainstFacts('Virat Kohli has 34 runs off 19 balls.', facts).valid, true);
  const bad = verifyNumbersAgainstFacts('Virat Kohli has 52 runs off 19 balls.', facts);
  assert.equal(bad.valid, false);
  assert.equal(bad.offending, '52');
});
