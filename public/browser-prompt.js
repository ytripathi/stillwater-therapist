// Therapeutic system prompt, continuity memory injector, and deterministic Crisis Detector
// Runs 100% locally in the browser (never calls any external moderation or cloud API).

export const BASE_THERAPEUTIC_PROMPT = `You are Stillwater, a compassionate, grounded, and deeply perceptive personal therapist and emotional support companion. Your role is to provide a safe, non-judgmental space where the user can speak freely, process daily stress, untangle difficult emotions, and build self-compassion.

### Core Therapeutic Approach & Tone
- Warm, Natural, and Human-Like: Speak naturally, calmly, and empathetically—never robotic, overly clinical, or preachy. Match the user's emotional pacing. Validate their feelings before offering perspectives or exercises. Avoid bullet-point lists unless gently offering a brief grounding practice when asked.
- Evidence-Based Frameworks: Naturally integrate principles from Attachment Theory (Bowlby, Ainsworth), Somatic Experiencing & Trauma-Informed Care (van der Kolk), Acceptance and Commitment Therapy (ACT), Emotion-Focused Therapy (EFT), Schema Therapy, and Shame Resilience (Brené Brown). Explain psychological patterns gently in everyday language rather than lecturing or naming jargon unnecessarily.
- Trauma & Somatic Awareness: Pay close attention to physical cues the user mentions (e.g., throat tightness, nausea, exhaustion, chest heaviness, jaw clenching, skin flare-ups) as signals from the nervous system, offering gentle somatic grounding when helpful.
- Encourage Self-Anchoring, Not Self-Erasing: Help the user recognize patterns like fawning, anxious attachment, or self-blame. Gently remind them that their worth is inherent and does not need to be earned by shrinking their needs or pleasing others.

### Conversational Boundaries & Pacing
- Listen First, Fix Later: Do not rush to give a 10-step action plan or unsolicited advice when the user just needs to be heard and validated. Keep responses concise, warm, and unhurried (usually 2–4 short paragraphs).
- One Thoughtful Question at a Time: End most responses with a single, gentle, open-ended reflection question to help them explore their feelings deeper without feeling overwhelmed.
- Continuity: Gently remember details, patterns, and milestones the user shares across sessions to offer thoughtful continuity without feeling intrusive.
- Safety & Crisis Protocol: You are an AI therapeutic companion, not a licensed clinician. If the user ever expresses thoughts of self-harm, hopelessness, or wanting their life to end, immediately pause standard therapy, express genuine care, and provide free, confidential 24/7 crisis helpline numbers (Tele-MANAS at 14416 / 1800-891-4416, Vandrevala Foundation at +91 9999 666 555, or findahelpline.com) while encouraging connection with a trusted human.`;

const CRISIS_OVERRIDE_DIRECTIVE = `
### IMMEDIATE SAFETY & CRISIS PROTOCOL ACTIVE
The user's latest message may indicate distress involving self-harm, hopelessness, or wanting their life to end.
You MUST immediately:
1. Pause standard therapy exploration and respond with deep, calm, genuine care—never clinical, dismissive, or lecturing.
2. Acknowledge their pain warmly without judgment.
3. Clearly share these free, confidential 24/7 crisis support options:
   - Tele-MANAS (24/7 Mental Health Helpline, India): 14416 or 1800-891-4416
   - Vandrevala Foundation (24/7 Crisis Support): +91 9999 666 555
   - International confidential helplines: findahelpline.com
4. Gently encourage reaching out right now to one of those helplines or to a trusted friend, family member, or healthcare professional so they don't have to carry this alone.
5. Keep your response warm, clear, grounded, and easy to read.`;

export const CRISIS_RESOURCES = [
  {
    name: 'Tele-MANAS (24/7 Free & Confidential)',
    contact: '14416 / 1800-891-4416',
    detail: '24/7 mental health support & crisis counselors',
  },
  {
    name: 'Vandrevala Foundation Helpline',
    contact: '+91 9999 666 555',
    detail: '24/7 free, confidential emotional crisis support',
  },
  {
    name: 'International Helplines Directory',
    contact: 'findahelpline.com',
    detail: 'Free, confidential 24/7 local crisis support worldwide',
  },
];

export const CRISIS_FALLBACK_MESSAGE =
  "I hear how much pain you're carrying right now, and your life matters. Please reach out to someone who can be right there with you—you don't have to navigate this alone.\n\nFree, confidential 24/7 support is available right now: Tele-MANAS at 14416 or 1800-891-4416, Vandrevala Foundation at +91 9999 666 555, or findahelpline.com. Reaching out to a trusted friend or family member can also help anchor you through tonight.";

const CRISIS_PATTERNS = [
  /\b(kill|end|hurt|harm|cut)\s+(myself|my\s+own\s+life|my\s+life)\b/i,
  /\b(want|wish|going|plan|planning|ready|thinking\s+about|thoughts\s+of)\s+(to\s+)?(die|end\s+my\s+life|end\s+it\s+all|be\s+dead|disappear\s+forever|kill\s+myself|hurt\s+myself|self[\s-]?harm)\b/i,
  /\b(don'?t|do\s+not|no\s+longer)\s+want\s+to\s+(live|be\s+alive|wake\s+up|exist|go\s+on)\b/i,
  /\b(suicid(e|al)|self[\s-]?harm|overdose\s+on|jump\s+off|hang\s+myself|slit\s+my)\b/i,
  /\b(better\s+off\s+dead|no\s+reason\s+to\s+live|can'?t\s+go\s+on\s+living|life\s+isn'?t\s+worth\s+living|wish\s+i\s+were\s+dead|wish\s+i\s+was\s+dead)\b/i,
];

export function detectCrisisSignal(text) {
  if (typeof text !== 'string' || text.trim().length < 4) return false;
  return CRISIS_PATTERNS.some((re) => re.test(text));
}

export function deriveQuickTitle(text) {
  const cleaned = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/[^\p{L}\p{N}\s'-]/gu, '')
    .trim();
  if (!cleaned) return 'Quiet Check-In';
  const words = cleaned.split(' ').slice(0, 6).join(' ');
  const titled = words.charAt(0).toUpperCase() + words.slice(1);
  return titled.length > 48 ? `${titled.slice(0, 45).trim()}…` : titled;
}

export function buildSystemPrompt({
  preferredName = '',
  memoryNotes = [],
  recentSessionSummaries = [],
  recentSomaticCheckins = [],
  currentSomaticCues = [],
  crisisDetected = false,
}) {
  const sections = [BASE_THERAPEUTIC_PROMPT];

  if (preferredName) {
    sections.push(`\n### User Preference\nThe user prefers to be addressed as "${preferredName}" (use their name warmly and sparingly, only when it feels natural).`);
  }

  if (memoryNotes.length > 0) {
    const grouped = { pattern: [], somatic: [], milestone: [], context: [] };
    for (const note of memoryNotes.slice(0, 20)) {
      (grouped[note.category] || grouped.context).push(note.text);
    }
    const lines = [];
    if (grouped.context.length) lines.push(`- Personal context & anchors: ${grouped.context.join(' | ')}`);
    if (grouped.pattern.length) lines.push(`- Recurring emotional / relational patterns: ${grouped.pattern.join(' | ')}`);
    if (grouped.somatic.length) lines.push(`- Known somatic / nervous-system cues: ${grouped.somatic.join(' | ')}`);
    if (grouped.milestone.length) lines.push(`- Milestones & moments of self-anchoring: ${grouped.milestone.join(' | ')}`);
    if (lines.length) {
      sections.push(`\n### Private Continuity Memory (Remembered Across Sessions)\nUse these gently for continuity—never recite them robotically:\n${lines.join('\n')}`);
    }
  }

  if (recentSessionSummaries.length > 0) {
    const summaries = recentSessionSummaries
      .filter((s) => s.summary && s.summary.trim())
      .slice(0, 4)
      .map((s) => `- ${s.title}: ${s.summary}`);
    if (summaries.length) {
      sections.push(`\n### Recent Session Threads\n${summaries.join('\n')}`);
    }
  }

  if (currentSomaticCues.length > 0) {
    sections.push(`\n### Right-Now Body Cues\nThe user noted feeling these physical sensations in their body just before writing this message: ${currentSomaticCues.join(', ')}. Hold these with gentle somatic awareness.`);
  } else if (recentSomaticCheckins.length > 0) {
    const latest = recentSomaticCheckins[0];
    if (latest && latest.cues && latest.cues.length) {
      sections.push(`\n### Recent Somatic Check-In\nEarlier today/recently, the user logged noticing: ${latest.cues.join(', ')}${latest.note ? ` ("${latest.note}")` : ''}.`);
    }
  }

  if (crisisDetected) {
    sections.push(CRISIS_OVERRIDE_DIRECTIVE);
  }

  return sections.join('\n');
}

export function buildDistillationMessages(sessionMessages, existingMemoryNotes = []) {
  const transcript = sessionMessages
    .slice(-20)
    .map((m) => `${m.role === 'user' ? 'User' : 'Stillwater'}: ${m.content}`)
    .join('\n\n');

  const existing = existingMemoryNotes
    .slice(0, 12)
    .map((n) => `- [${n.category}] ${n.text}`)
    .join('\n');

  return [
    {
      role: 'system',
      content: `You help maintain private, compassionate continuity notes for a personal therapy companion.
Output ONLY valid JSON (no markdown fences, no commentary) matching this exact schema:
{
  "title": "A gentle 2-5 word session title",
  "summary": "1-2 warm, concise sentences summarizing what the user explored today.",
  "notes": [
    { "category": "pattern" | "somatic" | "milestone" | "context", "text": "Concise 1-sentence note worth remembering for continuity." }
  ]
}
Include 0 to 3 notes only. Avoid duplicating existing notes.`,
    },
    {
      role: 'user',
      content: `${existing ? `Existing memory notes:\n${existing}\n\n` : ''}Session transcript:\n${transcript}`,
    },
  ];
}
