# Product requirements and policy decisions

## Problem
~1 in 3 events has a wrong headcount; caterers over-order (₹40–60k). Replies are free text. Automate invitation, chasing, interpretation, seating and the final report. Guests and host only; never the caterer.

## Confirmed by the assignment brief and master prompt
- Input: Excel with `Guests` (guest_id, name, email, vip) and `Event` (event_id, event_name, venue_capacity, host_email, reminder_gap_minutes, rsvp_window_minutes).
- One invitation per guest; reminder after the gap; max 2 reminders; none to declined / do-not-contact guests.
- Maybe/unclear => exactly one clarification; still unclear => not attending.
- Plus-ones take seats; capacity is never exceeded; VIPs first, then reply order; the rest waitlisted and told.
- Silent VIP at close: not counted, host gets `[EV] ESCALATION [Gxxx]` immediately.
- Final email `[EV] Final headcount`, lines `G001 | ATTENDING | 2`; third field is the party size including the guest; totals and dietary counts below.
- Invalid file: host told, nothing goes to guests, whole file validated first.
- Every email subject starts with `[EVENT_ID]`.

## Proposed product decisions (need your approval, they change seating or communication)
| # | Question | Default implemented | Status |
|---|---|---|---|
| 1 | Party does not fit in the remaining seats | The whole party is waitlisted (never split) and allocation continues, so a smaller later party can still take leftover seats | **Needs approval** |
| 2 | VIP party larger than the remaining seats | Same rule: VIPs go first, but a VIP party that does not fit is waitlisted whole; host sees it in the report | **Needs approval** |
| 3 | Guest corrects an earlier RSVP before close | The latest clear reply wins; ordering uses the time of the reply that gave the current answer. "Do not contact" is permanent | **Needs approval** |
| 4 | Reply after the window closes | Stored for audit, never counted, final report is immutable; no email is sent in response | **Needs approval** |
| 5 | Conflicting dietary requirements | Counted per person per requirement (a party can have vegetarian x1 and vegan x1); only seated attendees counted; labels normalised (veg -> vegetarian) | Proposed |
| 6 | Finalise at the deadline or wait for host confirmation | Automatic at the deadline (brief: "when the window closes, the host gets one email") | Follows brief |
| 7 | Unclear-after-clarification and do-not-contact in the report | `NO_REPLY` for unclear, `DECLINED` for do-not-contact (only four statuses exist in the format) | **Needs approval** |
| 8 | VIP unclear after clarification | Treated as "has not replied": escalated | Proposed |
| 9 | Waitlist notice timing | Sent once at close, when seating is final (avoids telling someone "confirmed" then retracting) | Proposed |
| 10 | Window closes early if everyone replied | No; closes at the configured time | Proposed |
| 11 | Contradictory single message ("yes... but can't make it") | Treated as unclear => clarification | Proposed |
| 12 | Duplicate email address across guests | Allowed with a warning; replies must name the guest_id | Proposed |
| 13 | Reminder timing | k x gap after the invitation; a late tick sends one reminder at a time at least one gap apart | Proposed |
| 14 | Automatic replies to guests | **Acknowledgment** after a clear reply from someone attending ("we have you down as ...; seats are decided when replies close"; never says "confirmed"). If the guest also asked something, an **AI-written answer** is added, written at a medium temperature (0.5) from only the facts we hold; anything else is answered "I do not have that detail yet, I have passed it to the host" and flagged under Needs you. **Never sent to a guest who declined or asked to be left alone** (the brief: they are never emailed again); their questions go to the host instead. Max 3 automatic replies per guest; none after the window closes or to auto-replies. Answers with links, addresses or seat promises are discarded. | **Added at the user's request; confirm** |
