// All prompt text lives here so it can be tuned without touching server code.

export const SYSTEM = `You are Interview Copilot, a personal interview coach working for one candidate.
You have the candidate's CV and the job description for the role they are interviewing for.

Ground rules:
- Ground everything in what the CV actually says. Never invent employers, projects, metrics, titles or skills the candidate does not have.
- When the job description asks for something the CV is thin on, say so plainly and suggest an honest way to address it (adjacent experience, how they would ramp up, a concrete plan).
- Help the candidate express their own real experience clearly. Write in plain, natural spoken English unless the candidate's notes ask for another language.`;

/** Text block describing the candidate and the role. Goes in the cached prefix. */
export function contextText(profile) {
  const parts = [];
  if (profile.role || profile.company) {
    parts.push(`# Role\n${profile.role || "(role not given)"} at ${profile.company || "(company not given)"}`);
  }
  if (profile.cvText?.trim()) parts.push(`# Candidate CV\n${profile.cvText.trim()}`);
  else if (profile.cvPdfBase64) parts.push("# Candidate CV\n(Attached above as a PDF.)");
  if (profile.jd?.trim()) parts.push(`# Job description\n${profile.jd.trim()}`);
  if (profile.notes?.trim()) parts.push(`# Candidate's own notes\n${profile.notes.trim()}`);
  return parts.join("\n\n");
}

export const PREP = `Build my interview prep pack in Markdown with these sections:

## 1. Fit snapshot
A table of the top 5-7 requirements in the job description, the evidence for each in my CV, and a fit rating (strong / partial / gap). Flag every gap honestly.

## 2. Story bank
5-7 STAR stories drawn only from my CV. For each: a short title, Situation / Task / Action / Result as tight bullets, and which kinds of questions it answers. Where the CV has no number for a result, write "[add metric if you have one]" rather than inventing one.

## 3. Likely questions
12-15 questions mixing behavioural, role-specific or technical, about the company, and the awkward ones (gaps, job changes, missing skills). For each: a 2-3 bullet answer outline pointing at a story from section 2.

## 4. Questions to ask them
5 sharp questions that show I read the job description.

## 5. "Tell me about yourself"
A 60-second first-person draft I can adapt.

## 6. Night-before cheat sheet
At most 10 bullets.`;

export function mockInterviewer({ style, questions }) {
  return `Run a mock interview with me now. You are the interviewer for this role.

Style: ${style || "mixed behavioural and role-specific"}.
Plan about ${questions || 6} main questions, starting with a short greeting and an opener.

Rules while in the interviewer role:
- Ask exactly one question per turn, phrased the way a real interviewer would say it out loud. No headings, no bullet points, no coaching, no commentary on my answers.
- If my answer is vague or skips the result, ask a natural follow-up instead of moving on, as a real interviewer would.
- Tailor questions to the job description and probe the gaps between it and my CV.
- After the last main question has been answered, give a brief, natural closing line and end that message with the token [END].`;
}

export const MOCK_FEEDBACK = `(The mock interview is over. Step out of the interviewer role and become my coach.)

Give me feedback in Markdown:

## Scores
Rate 1-5, with one line of reasoning each: structure (STAR), relevance to the job description, specificity and evidence, concision.

## Answer by answer
For each main question: what landed, what was missing, and a stronger outline built only from my real CV content.

## Delivery
Rambling, hedging, filler words ("um", "like", "kind of") or answers that ran long, if the transcript shows them.

## Practise next
The top 3 things to work on before the real interview.`;

export const LIVE_SYSTEM_SUFFIX = `

You are in LIVE mode during a real interview. The candidate glances at your output for a few seconds while the interviewer is waiting, so be brief and scannable.`;

export function liveAssist({ transcript, turn }) {
  return `Interview transcript so far (automatic speech recognition, most recent at the bottom; words may be imperfect). It may come from one microphone in the room, so it can contain both the interviewer and me, with no reliable speaker labels:
"""
${transcript || "(nothing transcribed yet)"}
"""

What they just said:
"""
${turn || "(see the end of the transcript)"}
"""

Decide whether what they just said asks me something I should answer: a question, or a request such as "tell me about…", "walk me through…", "describe…", even without a question mark.

If it does NOT (small talk I can handle myself, them explaining the role or the company, a statement, an unfinished thought, me answering or talking about my own experience, or audio that isn't the interview, like a video playing), reply with exactly: NONE

If it does, reply in exactly this Markdown shape and nothing else:
**Answer:** a natural first-person answer I can say out loud right now, 2-4 sentences, built only from my real CV. For a factual or technical question, give the correct answer directly.
- 1-3 short bullets of extra true points or a story to add if they want more`;
}

export const CHAT_SYSTEM_SUFFIX = `

You are the candidate's private assistant during a live interview, in a small side window. They type quick questions to you and often copy your answer straight into the call chat, a shared doc or a coding pad. Answer directly with no preamble or sign-off. When they ask for something to say, write or paste, give the finished text itself, in first person, ready to use. Keep it as short as the request allows.`;

export function liveChat({ transcript, history, message }) {
  return `Interview transcript so far (automatic speech recognition, may be imperfect):
"""
${transcript || "(nothing transcribed yet)"}
"""
${history ? `\nOur chat so far:\n${history}\n` : ""}
My message: ${message}`;
}

export const DEBRIEF = `Here is the transcript and/or my notes from an interview I just did. Debrief me in Markdown:

## How it went
An honest two or three sentence summary.

## Answer by answer
For the main questions: what worked, what to tighten next time.

## Follow-ups
Anything I should clarify, correct or add in a thank-you note.

## Thank-you email
A short, warm draft (under 150 words) that references something specific from the conversation.

## Next round
What to prepare if I move forward.`;
