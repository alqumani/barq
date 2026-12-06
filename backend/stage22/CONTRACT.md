# Stage 22 — QR التذكرة الرسمية: مسح السائق يُثبّت الصعود من السيرفر (v57)

Owner order (2026-12-06 23:49, via a separate voice chat): the QR on the
passenger's ticket IS his official ticket; ONE clear button opens it big;
the driver scans it and the scan itself — verified server-side — boards
the booking officially and shows the driver the confirmed details.

## What already existed (Stage 10/11, kept)
- Ticket payload `BARQ1.<bookingAppId>.<tripAppId|->.<check>`; the check
  tag is a 2-char base-36 FNV-1a tag over `bookingId|tripId|passengerPhone`.
- Passenger ticket screen (ticketView) + driver verify card with camera
  scan (vendored jsQR) and manual BRK entry.
- `driver_mark_boarded` — the guarded server boarding transition.

## Gaps this stage closes
1. Verification was CLIENT-side only: the tag recomputed in the browser
   and boarding was a separate manual button press. A forged payload
   was stopped only by the driver's local copy of his rows.
   → NEW `driver_scan_board(p_booking, p_check)`: server recomputes the
   tag (plpgsql FNV-1a twin), enforces that the caller IS the booking's
   driver (strict — no admin bypass on the scan path), boards an
   'accepted' booking atomically, is idempotent on an already-boarded
   booking (duplicate=true), and returns the confirmed booking details
   from the server (passenger, route, seats + seat numbers, fare,
   payment method).
2. Passenger entry was a small button among many, and the QR rendered
   at max 220px. → One prominent full-width button on the booking card
   («🎫 إظهار التذكرة — امسح الـ QR عند الصعود»), the small row button
   removed; the ticket screen renders the QR big (scale 9, up to
   320px), the BRK code large, the passenger's name on the ticket, and
   a brightness hint.
3. Driver result after a scan now states the boarding was recorded
   officially («سُجّل الصعود رسمياً») or that it was already recorded
   (re-scan of the same ticket), with the server's details.

## Not changed
- Payload format and the BRK human code (existing tickets stay valid).
- `driver_mark_boarded` (the non-scan «تأكيد صعود الراكب» button) and
  `driver_mark_no_show` — untouched.
- Manual BRK entry still resolves against the driver's own rows first
  (precise Arabic errors), then the server call is authoritative:
  with no payload tag (p_check null) the server enforces ownership +
  status; with a tag it also enforces the tag.
- 'assigned' (not yet accepted) bookings stay view-only in the verify
  card, exactly as before — boarding requires 'accepted', the same
  rule as driver_mark_boarded.
