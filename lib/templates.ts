import type { EventConfig, FinalSnapshot, Guest } from "./types";
import { formatFinalBody } from "./report";

const TZ = "Asia/Kolkata";

export function fmtTime(ms: number): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: TZ, day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
  }).format(new Date(ms)) + " IST";
}

const QUESTIONS = `Please reply to this email in your own words and tell us:
  1. Are you coming?
  2. Are you bringing anyone? If so, how many people?
  3. Do you (or anyone you are bringing) have any dietary requirements?`;

export const invite = (e: EventConfig, g: Guest, closeAt: number) => ({
  subject: `Invitation to ${e.event_name}`,
  body: `Hi ${g.name},

You are invited to ${e.event_name}.

${QUESTIONS}

Please reply by ${fmtTime(closeAt)}. Seats are limited, and anyone you bring takes a seat too.

Your reference: ${g.guest_id}
`,
});

export const reminder = (e: EventConfig, g: Guest, n: number, closeAt: number) => ({
  subject: `Reminder ${n} of ${2}: Invitation to ${e.event_name}`,
  body: `Hi ${g.name},

A quick reminder: we have not heard back about ${e.event_name}.

${QUESTIONS}

Please reply by ${fmtTime(closeAt)}.

Your reference: ${g.guest_id}
`,
});

export const clarification = (e: EventConfig, g: Guest, closeAt: number, answer?: string) => ({
  subject: `Please confirm your attendance`,
  body: `Hi ${g.name},

Thank you for your response.

Could you please confirm whether you will be attending the event?

Please also confirm whether you will be bringing anyone and whether you have any dietary requirements.

Event: ${e.event_name}. Please reply by ${fmtTime(closeAt)}.
${answer ? `\nAbout your question:\n${answer}\n` : ""}
Your reference: ${g.guest_id}
`,
});

export const waitlist = (e: EventConfig, g: Guest) => ({
  subject: `You are on the waitlist for ${e.event_name}`,
  body: `Hi ${g.name},

Thank you for your reply. ${e.event_name} is full, so we could not seat your party. You are on the WAITLIST and are not confirmed.

If seats open up we will be in touch. We are sorry we could not fit you in this time.
`,
});

export const finalReport = (e: EventConfig, s: FinalSnapshot) => ({
  subject: `Final headcount`,
  body: formatFinalBody(s),
});

export const escalation = (e: EventConfig, g: Guest, closeAt: number) => ({
  subject: `ESCALATION [${g.guest_id}]`,
  body: `VIP ${g.name} (${g.guest_id}, ${g.email}) has not given a clear reply by the time the RSVP window closed (${fmtTime(closeAt)}).

They are NOT counted in the headcount. Whether to hold a seat for them is your call.
`,
});

export const uploadError = (eventId: string | undefined, errors: string[]) => ({
  subject: `Problem with your guest list upload`,
  body: `We could not start the RSVP process because the file has problems:

${errors.map((x) => `  - ${x}`).join("\n")}

Nothing has been sent to any guest. Please fix the file and upload it again.
`,
});

/** Sent after a clear reply from someone attending. Never says "confirmed": seats are decided when replies close. */
export const ack = (e: EventConfig, g: Guest, plusOnes: number, dietary: string[], closeAt: number, answer?: string) => ({
  subject: `Thanks, we have your reply`,
  body: `Hi ${g.name},

Thanks for your reply to ${e.event_name}. We have you down as attending${plusOnes === 0 ? " on your own" : `, bringing ${plusOnes === 1 ? "one other person" : plusOnes + " others"} (${plusOnes + 1} seats in total)`}.${dietary.length ? ` We have noted: ${dietary.join(", ")}.` : ""}

Seats are decided when replies close at ${fmtTime(closeAt)}, and we will be in touch if anything changes. If your plans change before then, just reply to this email.
${answer ? `\nAbout your question:\n${answer}\n` : ""}
Your reference: ${g.guest_id}
`,
});

/** A reply to a question from someone who has already given a clear answer (or has no clarification left). */
export const answer = (e: EventConfig, g: Guest, text: string) => ({
  subject: `About your question`,
  body: `Hi ${g.name},

Thanks for getting in touch about ${e.event_name}.

${text}

Your reference: ${g.guest_id}
`,
});
