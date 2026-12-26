const config = require('./config');

// Local abusive/toxic word patterns for deterministic moderation fallback & zero-latency pre-screen
const ABUSIVE_PATTERNS = [
  /\b(idiot|moron|stupid\s+bastard|bastard|bitch|asshole|dickhead|motherfucker|fucker|fuck\s*you|stfu|kys|kill\s+yourself|die\s+loser|scumbag|retard|slut|whore|cunt|nigga|nigger|chutiya|madarchod|behenchod|bhenchod|bsdk|bhosdike|mc\s*bc|gandu|harami|kamina|kutte)\b/i,
  /\b(i\s+will\s+kill|gonna\s+hurt|go\s+die|hang\s+yourself)\b/i,
];

// Out-of-scope keywords that our stored ball-by-ball match data cannot answer
const UNANSWERABLE_PATTERNS = [
  /\b(weather|rain|temperature|humidity|forecast|pitch\s+report)\b/i,
  /\b(umpire|referee|commentator|attendance|crowd\s+size|ticket|price|salary|net\s+worth|wife|girlfriend|age|birthday|height|instagram|twitter)\b/i,
  /\b(next\s+match|tomorrow|yesterday|last\s+year|world\s+cup\s+winner|history|points\s+table|ipl|ranking|odds|betting|dream11|injury\s+update)\b/i,
  /\b(who\s+is\s+the\s+president|capital\s+of|recipe|poem|joke|code\s+me)\b/i,
];

function getActiveProvider() {
  if (config.aiProvider) {
    if (config.aiProvider === 'gemini' && config.geminiApiKey) return 'gemini';
    if (config.aiProvider === 'groq' && config.groqApiKey) return 'groq';
    if (config.aiProvider === 'openrouter' && config.openRouterApiKey) return 'openrouter';
    if (config.aiProvider === 'openai' && config.openAiApiKey) return 'openai';
  }
  if (config.geminiApiKey) return 'gemini';
  if (config.groqApiKey) return 'groq';
  if (config.openRouterApiKey) return 'openrouter';
  if (config.openAiApiKey) return 'openai';
  return 'grounded-engine';
}

async function fetchWithTimeout(url, options, timeoutMs = config.aiTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callLlm(systemPrompt, userPrompt, { maxTokens = 160, temperature = 0.2 } = {}) {
  const provider = getActiveProvider();
  if (provider === 'grounded-engine') return null;

  if (provider === 'gemini') {
    const model = config.aiModel || 'gemini-2.0-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      }),
    });
    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const data = await res.json();
    return data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  }

  // OpenAI-compatible providers: Groq, OpenRouter, OpenAI
  const endpointMap = {
    groq: {
      url: 'https://api.groq.com/openai/v1/chat/completions',
      key: config.groqApiKey,
      model: config.aiModel || 'llama-3.1-8b-instant',
    },
    openrouter: {
      url: 'https://openrouter.ai/api/v1/chat/completions',
      key: config.openRouterApiKey,
      model: config.aiModel || 'meta-llama/llama-3.1-8b-instruct:free',
    },
    openai: {
      url: 'https://api.openai.com/v1/chat/completions',
      key: config.openAiApiKey,
      model: config.aiModel || 'gpt-4o-mini',
    },
  };

  const target = endpointMap[provider];
  const res = await fetchWithTimeout(target.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${target.key}`,
    },
    body: JSON.stringify({
      model: target.model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  if (!res.ok) throw new Error(`${provider} HTTP ${res.status}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content?.trim() || null;
}

/**
 * Post-generation numeric guardrail: ensures every integer/decimal cited in an
 * LLM answer actually exists in the grounded facts JSON (prevents invented stats!).
 */
function verifyNumbersAgainstFacts(answerText, facts) {
  const factsStr = JSON.stringify(facts);
  const allowedNumbers = new Set(factsStr.match(/\d+(?:\.\d+)?/g) || []);
  // Always allow small structural ordinals / innings labels
  for (const trivial of ['0', '1', '2', '3', '4', '6', '10', '100']) allowedNumbers.add(trivial);
  const answerNumbers = answerText.match(/\d+(?:\.\d+)?/g) || [];
  for (const n of answerNumbers) {
    if (!allowedNumbers.has(n)) {
      return { valid: false, offending: n };
    }
  }
  return { valid: true };
}

function deterministicCommentary(ball) {
  const ov = ball.overBall;
  if (ball.isWicket) {
    return `${ov}: WICKET! ${ball.bowler} removes ${ball.dismissedBatter || ball.batter} (${ball.wicketKind || 'out'}). Huge breakthrough for ${ball.bowlingTeam}!`;
  }
  if (ball.extraType === 'WD') {
    return `${ov}: Wide from ${ball.bowler}, +${ball.extras} extra added to ${ball.battingTeam}'s total.`;
  }
  if (ball.extraType === 'NB') {
    return `${ov}: No-ball by ${ball.bowler}! Free extra run for ${ball.battingTeam} and the ball must be re-bowled.`;
  }
  if (ball.runsBatter === 6) {
    return `${ov}: SIX! ${ball.batter} launches ${ball.bowler} over the rope for a maximum!`;
  }
  if (ball.runsBatter === 4) {
    return `${ov}: FOUR! Crisp boundary from ${ball.batter} off ${ball.bowler}.`;
  }
  if (ball.runsBatter === 3) {
    return `${ov}: Three well-run runs by ${ball.batter} off ${ball.bowler}, sharp running between the wickets.`;
  }
  if (ball.runsBatter === 2) {
    return `${ov}: ${ball.batter} works ${ball.bowler} into the gap and comes back comfortably for two.`;
  }
  if (ball.runsBatter === 1) {
    return `${ov}: Single taken by ${ball.batter} off ${ball.bowler}, rotating the strike.`;
  }
  return `${ov}: Dot ball — ${ball.bowler} keeps it tight to ${ball.batter}, no run.`;
}

function deterministicAnswer(question, facts) {
  const q = String(question || '').trim().toLowerCase();

  if (!q) {
    return {
      answer: 'Please ask a question about the live match, such as the score, top scorer, leading wicket-taker, or run rate.',
      refused: true,
    };
  }

  if (UNANSWERABLE_PATTERNS.some((re) => re.test(q))) {
    return {
      answer:
        "I can only answer questions from this match's stored ball-by-ball data. I don't have data on that topic, so I won't guess.",
      refused: true,
    };
  }

  if (facts.totalBallsRecorded === 0) {
    return {
      answer: 'No deliveries have been recorded in this round yet, so there are no stats to report yet.',
      refused: true,
    };
  }

  if (/(top\s+scorer|highest\s+scorer|most\s+runs|leading\s+run|best\s+batter|best\s+batsman)/.test(q)) {
    const tb = facts.topBatter;
    if (!tb) return { answer: 'No batting stats are available yet.', refused: true };
    return {
      answer: `${tb.name} (${tb.team}) is the top scorer with ${tb.runs} runs off ${tb.balls} balls (${tb.fours} fours, ${tb.sixes} sixes, SR ${tb.strikeRate}, ${tb.dismissal}).`,
      refused: false,
    };
  }

  if (/(top\s+bowler|most\s+wickets|leading\s+wicket|best\s+bowler|highest\s+wicket)/.test(q)) {
    const bw = facts.topBowler;
    if (!bw) return { answer: 'No bowling stats are available yet.', refused: true };
    return {
      answer: `${bw.name} (${bw.team}) leads the bowling with ${bw.wickets} wicket${bw.wickets === 1 ? '' : 's'} for ${bw.runsConceded} runs in ${bw.overs} overs (economy ${bw.economy}).`,
      refused: false,
    };
  }

  if (/(run\s*rate|required|rrr|crr|need|chase|target)/.test(q)) {
    if (facts.target) {
      return {
        answer: `${facts.battingTeam} are ${facts.currentScore} in ${facts.currentOvers} overs chasing ${facts.target}. They need ${facts.runsNeeded} runs from ${facts.ballsRemaining} balls (CRR ${facts.currentRunRate}, RRR ${facts.requiredRunRate}).`,
        refused: false,
      };
    }
    return {
      answer: `${facts.battingTeam} have a current run rate of ${facts.currentRunRate} (${facts.currentScore} in ${facts.currentOvers} overs). There is no target yet as this is the 1st innings.`,
      refused: false,
    };
  }

  if (/(last\s+over|previous\s+over|recent\s+over)/.test(q)) {
    if (!facts.lastOver) return { answer: 'No overs have been bowled yet.', refused: true };
    const ov = facts.lastOver;
    return {
      answer: `Over ${ov.over} bowled by ${ov.bowler} produced ${ov.runs} run${ov.runs === 1 ? '' : 's'} and ${ov.wickets} wicket${ov.wickets === 1 ? '' : 's'} (${ov.balls.join(' ')}).`,
      refused: false,
    };
  }

  if (/(six|four|boundar|extra|wide|no.?ball|dot)/.test(q)) {
    const s1 = facts.innings1Summary;
    const s2 = facts.innings2Summary;
    const active = facts.currentInnings === 1 ? s1 : s2;
    return {
      answer: `In innings ${facts.currentInnings}, ${active.team} have hit ${active.fours} fours and ${active.sixes} sixes, with ${active.extras} extras and ${active.dotBalls} dot balls.`,
      refused: false,
    };
  }

  if (/(wicket|fall|out|dismiss)/.test(q)) {
    if (facts.fallOfWickets.length === 0) {
      return {
        answer: `No wickets have fallen in the current innings yet (${facts.battingTeam} ${facts.currentScore} in ${facts.currentOvers} overs).`,
        refused: false,
      };
    }
    const lastW = facts.fallOfWickets[facts.fallOfWickets.length - 1];
    return {
      answer: `${facts.fallOfWickets.length} wicket${facts.fallOfWickets.length === 1 ? '' : 's'} fallen in innings ${facts.currentInnings}. Most recent: ${lastW.batter} fell at ${lastW.runsAtFall}/${lastW.wicketNumber} (${lastW.over} ov).`,
      refused: false,
    };
  }

  if (/(who\s+is\s+batting|crease|batter|batsm|striker)/.test(q)) {
    if (facts.currentBatters.length === 0) {
      return { answer: 'No active batters are currently recorded.', refused: true };
    }
    const line = facts.currentBatters
      .map((b) => `${b.name} ${b.runs}*(${b.balls})`)
      .join(' and ');
    return {
      answer: `Currently at the crease for ${facts.battingTeam}: ${line}.`,
      refused: false,
    };
  }

  if (/(score|status|winning|who\s+won|result|match|how\s+is|summary|update)/.test(q)) {
    if (facts.resultText) {
      return {
        answer: `Result: ${facts.resultText} (${facts.innings1Summary.team} ${facts.innings1Summary.score} vs ${facts.innings2Summary.team} ${facts.innings2Summary.score}).`,
        refused: false,
      };
    }
    const base = `${facts.battingTeam} are ${facts.currentScore} in ${facts.currentOvers}/${facts.maxOvers} overs (CRR ${facts.currentRunRate}).`;
    const extra = facts.target
      ? ` Chasing ${facts.target}, they need ${facts.runsNeeded} off ${facts.ballsRemaining} balls.`
      : '';
    return { answer: `${base}${extra}`, refused: false };
  }

  // Check if user asked about a specific player in our stored match
  const matchedBatter = facts.batters.find((b) =>
    q.includes(b.name.toLowerCase()) || q.includes(b.name.toLowerCase().split(' ').pop())
  );
  if (matchedBatter) {
    return {
      answer: `${matchedBatter.name} (${matchedBatter.team}) scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate}, ${matchedBatter.dismissal}).`,
      refused: false,
    };
  }

  const matchedBowler = facts.bowlers.find((bw) =>
    q.includes(bw.name.toLowerCase()) || q.includes(bw.name.toLowerCase().split(' ').pop())
  );
  if (matchedBowler) {
    return {
      answer: `${matchedBowler.name} (${matchedBowler.team}) has bowled ${matchedBowler.overs} overs, conceding ${matchedBowler.runsConceded} runs for ${matchedBowler.wickets} wicket${matchedBowler.wickets === 1 ? '' : 's'} (economy ${matchedBowler.economy}).`,
      refused: false,
    };
  }

  return {
    answer:
      "I can't answer that from the stored match data alone. Try asking about the live score, top scorer, top bowler, run rate, last over, wickets, extras, or a specific player in this match.",
    refused: true,
  };
}

function deterministicInningsSummary(scorecard, inningsNum) {
  const inn = scorecard.innings[inningsNum];
  const topBat = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
  const topBowl = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
  const bestOver = [...inn.oversSummary].sort((a, b) => b.runs - a.runs)[0];

  const h1 = `${inn.battingTeam} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs at a run rate of ${inn.runRate} (${inn.fours} fours, ${inn.sixes} sixes).`;
  const h2 = topBat
    ? `Top batting effort: ${topBat.name} scored ${topBat.runs} off ${topBat.balls} balls (SR ${topBat.strikeRate}).`
    : `No individual batter reached double figures in the innings.`;
  const h3 = topBowl
    ? `Bowling highlight: ${topBowl.name} returned ${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs${bestOver ? `; biggest over was over ${bestOver.over} (${bestOver.runs} runs).` : '.'}`
    : `Extras contributed ${inn.extras.total} runs to the total.`;

  return [h1, h2, h3];
}

function createAiService() {
  async function generateBallCommentary(ball) {
    const provider = getActiveProvider();
    if (provider !== 'grounded-engine') {
      try {
        const system =
          'You are a crisp cricket commentator. Write EXACTLY ONE short exciting sentence (max 22 words) describing ONLY the provided delivery JSON. Never invent player stats, match scores, or crowd details.';
        const prompt = JSON.stringify({
          overBall: ball.overBall,
          batter: ball.batter,
          bowler: ball.bowler,
          battingTeam: ball.battingTeam,
          bowlingTeam: ball.bowlingTeam,
          runsBatter: ball.runsBatter,
          extras: ball.extras,
          extraType: ball.extraType,
          isWicket: ball.isWicket,
          wicketKind: ball.wicketKind,
        });
        const text = await callLlm(system, prompt, { maxTokens: 60, temperature: 0.4 });
        if (text) {
          return { commentary: text.replace(/^["']|["']$/g, '').split('\n')[0], source: provider };
        }
      } catch {
        // Fall through to deterministic grounded commentary
      }
    }
    return { commentary: deterministicCommentary(ball), source: 'grounded-engine' };
  }

  async function answerQuestion(question, facts) {
    const q = String(question || '').trim();
    if (!q) {
      return {
        answer: 'Ask a question about the match score, top scorer, top bowler, run rate, or last over.',
        refused: true,
        source: 'grounded-engine',
      };
    }

    // Immediate refusal for clearly out-of-scope questions (never let LLM hallucinate)
    if (UNANSWERABLE_PATTERNS.some((re) => re.test(q))) {
      return {
        answer:
          "I can only answer questions backed by this match's stored ball-by-ball data. I don't have information on that, so I won't make it up.",
        refused: true,
        source: 'guardrail',
      };
    }

    const provider = getActiveProvider();
    if (provider !== 'grounded-engine' && facts.totalBallsRecorded > 0) {
      try {
        const system = [
          'You are Krikbuzz Live AI. Answer the fan question using ONLY the JSON match facts provided.',
          'STRICT RULES:',
          '1. NEVER invent, estimate, or round any number not present in the JSON.',
          '2. If the question cannot be answered strictly from the JSON, start with "REFUSE:" and explain why briefly.',
          '3. Keep the answer concise (1-2 sentences).',
        ].join('\n');

        const text = await callLlm(
          system,
          `MATCH FACTS JSON:\n${JSON.stringify(facts)}\n\nQUESTION: ${q}`,
          { maxTokens: 140, temperature: 0.0 }
        );

        if (text) {
          if (/^REFUSE:/i.test(text)) {
            return {
              answer: text.replace(/^REFUSE:\s*/i, '').trim(),
              refused: true,
              source: provider,
            };
          }
          // Verify every number in LLM response actually exists in the grounded facts
          const check = verifyNumbersAgainstFacts(text, facts);
          if (check.valid) {
            return { answer: text, refused: false, source: provider };
          }
          console.warn(`[ai] Blocked LLM answer with ungrounded number: ${check.offending}`);
        }
      } catch (err) {
        console.warn('[ai] LLM ask failed, falling back to grounded engine:', err.message);
      }
    }

    const local = deterministicAnswer(q, facts);
    return { ...local, source: 'grounded-engine' };
  }

  async function moderateChat(text) {
    const cleaned = String(text || '').trim();
    if (!cleaned) return { allowed: false, reason: 'Message cannot be empty.' };
    if (cleaned.length > 300) return { allowed: false, reason: 'Message must be 300 characters or fewer.' };

    // Fast deterministic pre-screen (catches slurs, profanity, threats immediately)
    for (const pattern of ABUSIVE_PATTERNS) {
      if (pattern.test(cleaned)) {
        return {
          allowed: false,
          reason: 'Message blocked by moderation: abusive or disrespectful language is not allowed.',
          source: 'rule-filter',
        };
      }
    }

    // Optional LLM moderation pass for subtle toxicity
    const provider = getActiveProvider();
    if (provider !== 'grounded-engine') {
      try {
        const system =
          'Classify if the cricket fan chat message contains harassment, hate speech, threats, or severe abuse. Mild sports banter like "what a bad shot" or "come on India" is ALLOWED. Reply ONLY with "ALLOW" or "BLOCK: <short reason>".';
        const verdict = await callLlm(system, cleaned, { maxTokens: 30, temperature: 0.0 });
        if (verdict && /^BLOCK:/i.test(verdict)) {
          return {
            allowed: false,
            reason: verdict.replace(/^BLOCK:\s*/i, '').trim() || 'Blocked by AI moderation.',
            source: provider,
          };
        }
      } catch {
        // Don't take down chat if external LLM times out after local filter passed
      }
    }

    return { allowed: true, source: provider };
  }

  async function generateInningsSummary(scorecard, inningsNum) {
    const inn = scorecard.innings[inningsNum];
    const provider = getActiveProvider();
    if (provider !== 'grounded-engine') {
      try {
        const system =
          'Summarize this completed cricket innings in EXACTLY 3 short bullet highlights using ONLY the numbers in the JSON. Return a valid JSON array of 3 strings.';
        const raw = await callLlm(system, JSON.stringify(inn), { maxTokens: 200, temperature: 0.2 });
        if (raw) {
          const jsonMatch = raw.match(/\[[\s\S]*\]/);
          if (jsonMatch) {
            const arr = JSON.parse(jsonMatch[0]);
            if (Array.isArray(arr) && arr.length >= 3) {
              return { highlights: arr.slice(0, 3).map(String), source: provider };
            }
          }
        }
      } catch {
        // Fall through to deterministic summary
      }
    }
    return { highlights: deterministicInningsSummary(scorecard, inningsNum), source: 'grounded-engine' };
  }

  return {
    provider: getActiveProvider(),
    generateBallCommentary,
    answerQuestion,
    moderateChat,
    generateInningsSummary,
    verifyNumbersAgainstFacts,
  };
}

module.exports = { createAiService, verifyNumbersAgainstFacts };
