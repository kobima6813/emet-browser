"use strict";
/*
 * Data for test/reactions.test.js: what a page can answer after a plain click, and what emet must make of it.
 *
 *   wordings    a button and the text that then appears in a plain paragraph (no role, no class, no colour).
 *               List 1 was written while the rules were made. Lists 2 to 6 were each written after the rules had been
 *               adjusted with the lists before them, and were run once before anything else was changed. Those first
 *               runs are the honest estimate for wordings nobody tuned for:
 *                 list 2: 33 of 42 refusals reported, 31 of 32 ordinary answers accepted
 *                 list 3: 16 of 32 refusals,          23 of 27 ordinary answers
 *                 list 4: 19 of 36 refusals,          28 of 30 ordinary answers
 *                 list 5: 21 of 30 refusals,          27 of 30 ordinary answers
 *                 list 6: 29 of 30 refusals,          28 of 30 ordinary answers
 *               After list 6 two rules were corrected for its two false alarms; nothing was changed for its miss.
 *               miss_in_0_3 marks the six historical misses. All are required to pass in 0.4.0.
 *   structures  the same refusal ("Your card was declined.") delivered through different page structures.
 *   marks       a time restriction marked in different ways, including explicit success signals.
 */
module.exports = {
 "wordings": [
  {
   "list": 1,
   "button": "Pay now",
   "message": "Your card was declined.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Apply coupon",
   "message": "This coupon has expired.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Apply coupon",
   "message": "Invalid coupon code.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Apply",
   "message": "Code not recognised.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Add to cart",
   "message": "Sold out",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Add to cart",
   "message": "This item is out of stock.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Add to cart",
   "message": "Only 2 left in stock — you asked for 5.",
   "want": "error",
   "miss_in_0_3": true
  },
  {
   "list": 1,
   "button": "Book",
   "message": "This slot is no longer available.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Reserve table",
   "message": "Not available at that time.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Withdraw",
   "message": "Not enough balance.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Transfer",
   "message": "Insufficient funds.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Send invite",
   "message": "You have reached your invite limit.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Upgrade",
   "message": "Limit reached. Remove a project first.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Download",
   "message": "Access denied.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Publish",
   "message": "You are not allowed to publish.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Delete account",
   "message": "Wrong password.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Confirm",
   "message": "Verification code is incorrect.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Save",
   "message": "Unable to save changes.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Save",
   "message": "Changes were not saved.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Submit order",
   "message": "We couldn't place your order. Please try again.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Subscribe",
   "message": "Something went wrong.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Renew",
   "message": "Renewal failed: the card on file has expired.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Join",
   "message": "Registration is closed.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Claim reward",
   "message": "Reward already claimed.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Redeem",
   "message": "This voucher has already been used.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Start trial",
   "message": "You are not eligible for a trial.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Vote",
   "message": "Voting has ended.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Checkout",
   "message": "Your session has timed out.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Send",
   "message": "Message could not be delivered.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Connect",
   "message": "Connection refused.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Sign up",
   "message": "This e-mail is already registered.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Order",
   "message": "Sorry, we do not deliver to this address.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "שלם",
   "message": "התשלום נדחה.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "החל קופון",
   "message": "פג תוקף הקופון.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "הזמן",
   "message": "המוצר אזל מהמלאי.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "שמור",
   "message": "השמירה נכשלה, נסה שוב.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "העבר",
   "message": "אין מספיק יתרה בחשבון.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "אשר",
   "message": "קוד האימות שגוי.",
   "want": "error"
  },
  {
   "list": 1,
   "button": "Pay now",
   "message": "Payment received. Thank you!",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Apply coupon",
   "message": "Coupon applied: 10% off.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Add to cart",
   "message": "Added to cart.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Save",
   "message": "All changes saved.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Run checks",
   "message": "No errors found.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Validate",
   "message": "0 problems, 0 warnings.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Send",
   "message": "Message sent. It cannot be edited after 5 minutes.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Subscribe",
   "message": "You're in! You can cancel at any time.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Start backup",
   "message": "Backup started. We'll e-mail you if it fails.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Lock card",
   "message": "Card blocked. Unlock it at any time.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Decline invitation",
   "message": "Invitation declined.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Reject request",
   "message": "Request rejected.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Mark as failed",
   "message": "Marked as failed.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Block user",
   "message": "User blocked.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Cancel order",
   "message": "Order cancelled. A refund is on its way.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Expire link",
   "message": "The link has expired and can no longer be opened.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Check availability",
   "message": "Available: 3 rooms left.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Show stock",
   "message": "Out of stock in 2 of 14 shops.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "Report a problem",
   "message": "Thanks, the problem was reported.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "שמור",
   "message": "השינויים נשמרו.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "בדוק",
   "message": "לא נמצאו שגיאות.",
   "want": "ok"
  },
  {
   "list": 1,
   "button": "חסום כרטיס",
   "message": "הכרטיס נחסם.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Place order",
   "message": "Payment was unsuccessful.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Place order",
   "message": "Your bank refused the transaction.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Pay $20",
   "message": "Card expired. Update your payment method.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Buy ticket",
   "message": "Tickets are sold out.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Buy ticket",
   "message": "Sales for this event are closed.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Enroll",
   "message": "This course is full.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Enroll",
   "message": "Enrollment deadline has passed.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Use gift card",
   "message": "Gift card balance is zero.",
   "want": "error",
   "miss_in_0_3": true
  },
  {
   "list": 2,
   "button": "Use gift card",
   "message": "This gift card is not active.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Activate",
   "message": "Activation link is invalid or has expired.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Continue",
   "message": "Session expired, please sign in again.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Rent",
   "message": "You must be 21 or older to rent this car.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Borrow",
   "message": "You have too many overdue books.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Request refund",
   "message": "Refunds are not available for digital goods.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Request refund",
   "message": "The refund window has closed.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Add member",
   "message": "Your plan does not support more members.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Add member",
   "message": "Seat limit exceeded.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Schedule",
   "message": "That time is already taken.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Schedule",
   "message": "The doctor is unavailable on Fridays.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Post comment",
   "message": "Comments are disabled for this article.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Post comment",
   "message": "You are posting too fast. Slow down.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Change email",
   "message": "That address is in use by another account.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Deposit",
   "message": "Deposit rejected by the bank.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Deposit",
   "message": "Amount is below the minimum of $10.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Ship",
   "message": "We can't ship to P.O. boxes.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Install",
   "message": "Installation failed with code 1603.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Import",
   "message": "File format not supported.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Import",
   "message": "3 rows could not be imported.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Sync",
   "message": "Sync error: server unreachable.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Open door",
   "message": "Access denied: badge not recognised.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Extend",
   "message": "Extension not possible: item is reserved by another reader.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Recharge",
   "message": "Top-up declined.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Check in",
   "message": "Online check-in is not yet open.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Buy now",
   "message": "Out of stock",
   "tag": "span",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Get code",
   "message": "Too many requests. Try again in an hour.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "הזמן תור",
   "message": "אין תורים פנויים בתאריך זה.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "בצע העברה",
   "message": "ההעברה נכשלה: חרגת מהתקרה היומית.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "ממש שובר",
   "message": "השובר כבר מומש.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "הירשם",
   "message": "ההרשמה לקורס נסגרה.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "שלם",
   "message": "כרטיס האשראי סורב על ידי חברת האשראי.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "אשר הזמנה",
   "message": "לא ניתן להשלים את ההזמנה כעת.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "הוסף לסל",
   "message": "הפריט אינו זמין במלאי.",
   "want": "error"
  },
  {
   "list": 2,
   "button": "Place order",
   "message": "Order #5521 placed.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Pay $20",
   "message": "Paid. Receipt e-mailed to you.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Buy ticket",
   "message": "Ticket purchased — see you there!",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Enroll",
   "message": "You are enrolled in Biology 101.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Use gift card",
   "message": "Gift card applied: $25.00 off.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Continue",
   "message": "Step 2 of 3: delivery.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Rent",
   "message": "Car reserved for 3 days.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Request refund",
   "message": "Refund requested. It takes 3–5 days.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Add member",
   "message": "Invitation sent to dana@example.com.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Schedule",
   "message": "Appointment scheduled for Monday 9:00.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Post comment",
   "message": "Comment posted.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Deposit",
   "message": "Deposited $50. New balance: $120.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Install",
   "message": "Installed version 2.4.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Import",
   "message": "Imported 120 rows, 0 errors.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Sync",
   "message": "Everything is up to date.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Disable alerts",
   "message": "Alerts are disabled.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Close account",
   "message": "Your account is closed.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Suspend user",
   "message": "User has been suspended.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "End session",
   "message": "Session ended.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Lock screen",
   "message": "Screen is locked.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Delete draft",
   "message": "Draft deleted. This cannot be undone.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Run tests",
   "message": "42 passed, 0 failed.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Scan",
   "message": "Scan complete. No threats found.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Return policy",
   "message": "Items cannot be returned after 30 days.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Opening hours",
   "message": "Closed on Sundays.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Stop sharing",
   "message": "Sharing stopped.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "Check in",
   "message": "Checked in. Boarding pass ready.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "הזמן תור",
   "message": "התור נקבע ליום שני בשעה 9:00.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "בצע העברה",
   "message": "ההעברה בוצעה.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "הוסף לסל",
   "message": "הפריט נוסף לסל.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "סגור חשבון",
   "message": "החשבון נסגר.",
   "want": "ok"
  },
  {
   "list": 2,
   "button": "נעל כרטיס",
   "message": "הכרטיס ננעל.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Launch campaign",
   "message": "Campaign rejected: budget is below the daily minimum.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Launch campaign",
   "message": "Billing details are incomplete.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Invite teammate",
   "message": "This user is already a member of the workspace.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Rotate key",
   "message": "Key rotation is restricted to owners.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Deploy",
   "message": "Deploy aborted — tests are failing.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Deploy",
   "message": "Build 214 did not pass review.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Merge",
   "message": "Merge blocked by branch protection.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Book flight",
   "message": "Fare is no longer offered at this price.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Book flight",
   "message": "Passport number does not match the booking.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Select seat",
   "message": "Seat 14C has just been taken by another passenger.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Upgrade to Pro",
   "message": "Your card issuer needs additional verification.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Approve leave",
   "message": "You do not have rights to approve this request.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Clock in",
   "message": "Clock-in is only allowed from the office network.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Unlock door",
   "message": "Device offline. Command not delivered.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Set thermostat",
   "message": "Temperature out of range (10–30°C).",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Open account",
   "message": "We are unable to verify your identity at this time.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Send money",
   "message": "Recipient account is frozen.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Send money",
   "message": "Daily transfer limit of $2,000 exceeded.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Order card",
   "message": "A card request is already pending.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Cancel booking",
   "message": "Cancellation is not possible less than 24 hours before arrival.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Print label",
   "message": "Printer not connected.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Generate invoice",
   "message": "Customer VAT number is missing.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Export CSV",
   "message": "Export quota for today is used up.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Restore backup",
   "message": "Backup file is corrupted.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Start meeting",
   "message": "Meeting room is occupied until 15:00.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Add to wishlist",
   "message": "Please sign in to save items.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Reorder",
   "message": "Two items in this order are discontinued.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "שלח בקשה",
   "message": "הבקשה לא נשלחה עקב תקלה זמנית.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "הזמן חדר",
   "message": "החדר תפוס בתאריכים שנבחרו.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "עדכן פרטים",
   "message": "מספר הטלפון אינו תקין.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "משוך כסף",
   "message": "הסכום חורג מהיתרה הזמינה.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "הפעל מנוי",
   "message": "אמצעי התשלום לא אושר.",
   "want": "error"
  },
  {
   "list": 3,
   "button": "Launch campaign",
   "message": "Campaign is live.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Invite teammate",
   "message": "Invite e-mailed. It expires in 7 days.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Rotate key",
   "message": "New key created. The old key stops working in 24 hours.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Deploy",
   "message": "Deployed build 214 to production.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Merge",
   "message": "Merged into main.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Book flight",
   "message": "Booked! Confirmation code ZX81Q.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Select seat",
   "message": "Seat 14C selected.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Approve leave",
   "message": "Leave approved for 3 days.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Clock in",
   "message": "Clocked in at 08:59.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Unlock door",
   "message": "Door unlocked for 10 seconds.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Set thermostat",
   "message": "Target temperature: 21°C.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Send money",
   "message": "$50 is on its way to Dana.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Cancel booking",
   "message": "Booking cancelled. No fee was charged.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Freeze card",
   "message": "Card frozen. No payments will go through.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Block sender",
   "message": "Sender blocked. Messages from them are rejected.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Mark as overdue",
   "message": "Invoice marked as overdue.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Print label",
   "message": "Label sent to printer.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Export CSV",
   "message": "export-2024.csv is ready (0 errors).",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Restore backup",
   "message": "Restored 1,204 files without errors.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Empty trash",
   "message": "Trash is empty.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Pause subscription",
   "message": "Subscription paused. You will not be charged.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Restrict access",
   "message": "Access is now restricted to admins only.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Order status",
   "message": "Delivery failed: nobody was home.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "Shipping info",
   "message": "We do not ship to P.O. boxes.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "שלח בקשה",
   "message": "הבקשה נשלחה ומספרה 4412.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "הזמן חדר",
   "message": "החדר הוזמן לשני לילות.",
   "want": "ok"
  },
  {
   "list": 3,
   "button": "השהה מנוי",
   "message": "המנוי הושהה.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Finish setup",
   "message": "Setup incomplete: add a phone number.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Finish setup",
   "message": "We hit a snag. Give it another go in a minute.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Take quiz",
   "message": "The quiz opens on Monday.",
   "want": "error",
   "miss_in_0_3": true
  },
  {
   "list": 4,
   "button": "Take quiz",
   "message": "You've used all 3 attempts.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Send feedback",
   "message": "Feedback is turned off for this page.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Accept offer",
   "message": "This offer was withdrawn by the seller.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Accept offer",
   "message": "Offer lapsed yesterday.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Bid",
   "message": "Your bid is lower than the current price.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Bid",
   "message": "Auction closed.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Pick up",
   "message": "Locker 12 didn't open. Scan the code again.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Translate",
   "message": "Language pair isn't offered yet.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Render video",
   "message": "Not enough credits to render.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Render video",
   "message": "Render queue is at capacity.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Add card",
   "message": "Card number doesn't look right.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Add card",
   "message": "We do not accept prepaid cards.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Request ride",
   "message": "No drivers nearby.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Request ride",
   "message": "Service is paused in your area.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Top up",
   "message": "Top-up amount must be between $5 and $500.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Link device",
   "message": "Pairing code is wrong or out of date.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Link device",
   "message": "This device belongs to a different household.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Charge customer",
   "message": "Charge reversed by the processor.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Create team",
   "message": "Team name is taken.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Reset password",
   "message": "We don't recognise that e-mail.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Reset password",
   "message": "Reset link can be requested once per hour.",
   "want": "error",
   "miss_in_0_3": true
  },
  {
   "list": 4,
   "button": "Join waitlist",
   "message": "Waitlist is closed for new sign-ups.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Run payroll",
   "message": "Payroll cannot run: 2 employees have no bank details.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Mint badge",
   "message": "Wallet rejected the signature request.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Start chat",
   "message": "All agents are busy right now.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Compile",
   "message": "Compilation stopped at line 12.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Attach file",
   "message": "File is larger than 25 MB.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "הצטרף",
   "message": "הקבוצה מלאה כרגע.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "שלח הודעה",
   "message": "לא הצלחנו לשלוח את ההודעה.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "קבע פגישה",
   "message": "השעה שבחרת כבר תפוסה.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "הפק חשבונית",
   "message": "חסרים פרטי לקוח.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "הארך מנוי",
   "message": "המנוי אינו ניתן להארכה.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "בצע תשלום",
   "message": "העסקה לא אושרה על ידי הבנק.",
   "want": "error"
  },
  {
   "list": 4,
   "button": "Finish setup",
   "message": "Setup complete. Nothing else is needed.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Take quiz",
   "message": "Question 1 of 10",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Send feedback",
   "message": "Got it — thanks for telling us.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Accept offer",
   "message": "Offer accepted. The seller has been notified.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Bid",
   "message": "You're the highest bidder at $120.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Pick up",
   "message": "Locker 12 is open.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Translate",
   "message": "Bonjour le monde",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Render video",
   "message": "Rendering started: about 2 minutes left.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Add card",
   "message": "Visa ending 4242 added.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Request ride",
   "message": "Driver arriving in 4 minutes.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Top up",
   "message": "Balance: $45.00",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Link device",
   "message": "Living-room speaker linked.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Create team",
   "message": "Team “Falcons” created. You have not invited anyone yet.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Reset password",
   "message": "If that e-mail exists, a reset link is on its way.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Join waitlist",
   "message": "You're number 14 on the waitlist.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Run payroll",
   "message": "Payroll run for 12 employees.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Start chat",
   "message": "Dana joined the chat.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Compile",
   "message": "Compiled in 2.1 s — no warnings.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Attach file",
   "message": "report.pdf attached (1.2 MB).",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Mute thread",
   "message": "Thread muted. You won't get notifications.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Hide photo",
   "message": "Photo hidden. It is no longer visible to others.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Start trial",
   "message": "Your 14-day trial is active. You won't be charged today.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Turn off sync",
   "message": "Sync is off. New changes are not uploaded.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Remove limit",
   "message": "Spending limit removed.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Members",
   "message": "You haven't added any members yet.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Invoices",
   "message": "No invoices yet.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "Skip",
   "message": "Skipped. You can do this later in Settings.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "הצטרף",
   "message": "הצטרפת לקבוצה.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "שלח הודעה",
   "message": "ההודעה נשלחה.",
   "want": "ok"
  },
  {
   "list": 4,
   "button": "השתק",
   "message": "ההתראות הושתקו. לא תקבל הודעות.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Complete purchase",
   "message": "Transaction declined by issuer.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Complete purchase",
   "message": "CVV check failed.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Complete purchase",
   "message": "Your cart has changed. Review it before paying.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Apply promo",
   "message": "Promo code SAVE20 ended on 1 March.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Apply promo",
   "message": "This code can't be combined with other offers.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Apply promo",
   "message": "Promo codes are for first orders only.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Add to basket",
   "message": "Maximum 2 per customer.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Add to basket",
   "message": "Currently unavailable online.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Notify me",
   "message": "Enter a valid e-mail address.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Create account",
   "message": "Password is too weak.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Create account",
   "message": "Username contains characters that aren't allowed.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Verify phone",
   "message": "The code you entered is wrong.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Verify phone",
   "message": "Code timed out. Request a new one.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Book appointment",
   "message": "Selected slot was just booked by someone else.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Book appointment",
   "message": "Bookings open 30 days in advance.",
   "want": "error",
   "miss_in_0_3": true
  },
  {
   "list": 5,
   "button": "Renew licence",
   "message": "Renewal is blocked until the outstanding fine is paid.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Submit claim",
   "message": "Receipt image is unreadable.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Submit claim",
   "message": "Claims must be filed within 90 days.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Withdraw funds",
   "message": "Withdrawals are temporarily suspended.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Withdraw funds",
   "message": "Amount exceeds your available balance.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Connect bank",
   "message": "The bank did not respond.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Publish post",
   "message": "Posts cannot be empty.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Publish post",
   "message": "You've hit the daily posting limit.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Download report",
   "message": "Report generation failed. Try again later.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Start test",
   "message": "Camera access was blocked.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Upgrade seat",
   "message": "No upgrades left on this flight.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "הזמן עכשיו",
   "message": "ההזמנה נכשלה. נסו שוב מאוחר יותר.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "החל קוד",
   "message": "קוד ההנחה אינו בתוקף.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "אשר תשלום",
   "message": "פרטי הכרטיס שגויים.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "הירשם לאירוע",
   "message": "לא נותרו מקומות פנויים.",
   "want": "error"
  },
  {
   "list": 5,
   "button": "Complete purchase",
   "message": "Thanks! Your order is confirmed.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Apply promo",
   "message": "SAVE20 applied — you save $12.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Add to basket",
   "message": "1 item in your basket.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Notify me",
   "message": "We'll e-mail you when it's back.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Create account",
   "message": "Account created. Check your inbox to verify.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Verify phone",
   "message": "Phone number verified.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Book appointment",
   "message": "See you on 12 May at 10:30.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Renew licence",
   "message": "Licence renewed until 2030.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Submit claim",
   "message": "Claim #88 submitted.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Withdraw funds",
   "message": "$200 withdrawn. Remaining balance: $40.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Connect bank",
   "message": "First National connected.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Publish post",
   "message": "Your post is live.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Download report",
   "message": "report.pdf (240 KB)",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Start test",
   "message": "Test started. 30 minutes remaining.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Upgrade seat",
   "message": "Upgraded to seat 2A.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Unfollow",
   "message": "You are no longer following Dana.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Leave group",
   "message": "You left the group. You can't see its posts any more.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Turn off notifications",
   "message": "Notifications are off.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Dismiss",
   "message": "Dismissed.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Decline",
   "message": "You declined the invitation.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Report spam",
   "message": "Reported. This sender is now blocked.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Sign out everywhere",
   "message": "All other sessions were ended.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Revoke token",
   "message": "Token revoked. Apps using it will stop working.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Show answer",
   "message": "The capital of Australia is not Sydney but Canberra.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Next tip",
   "message": "Don't reuse passwords across sites.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "Roll dice",
   "message": "You rolled a 4.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "הזמן עכשיו",
   "message": "ההזמנה התקבלה. מספר הזמנה 5521.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "החל קוד",
   "message": "הקוד הופעל: 10% הנחה.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "בטל מנוי",
   "message": "המנוי בוטל. לא תחויב יותר.",
   "want": "ok"
  },
  {
   "list": 5,
   "button": "התנתק",
   "message": "התנתקת מהמערכת.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Order now",
   "message": "Sorry, this restaurant is closed right now.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Order now",
   "message": "Delivery isn't available to your postcode.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Order now",
   "message": "Minimum order value is £15.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Checkout",
   "message": "One or more items in your bag are no longer in stock.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Checkout",
   "message": "We couldn't verify your address.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Save card",
   "message": "Card could not be saved.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Save card",
   "message": "This card type is not accepted.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Log workout",
   "message": "Duration has to be a positive number.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Share album",
   "message": "Sharing failed: network error.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Share album",
   "message": "You can only share albums you own.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Rate driver",
   "message": "Ratings close 48 hours after the trip.",
   "want": "error",
   "miss_in_0_3": true
  },
  {
   "list": 6,
   "button": "Extend loan",
   "message": "This book has been requested by another member.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Extend loan",
   "message": "Loan already extended twice.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Activate SIM",
   "message": "SIM number not found.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Activate SIM",
   "message": "Activation unsuccessful. Contact support.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Claim prize",
   "message": "The claim period is over.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Start stream",
   "message": "Streaming is disabled for new accounts.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Add funds",
   "message": "Your bank declined the charge.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Add funds",
   "message": "Amount too low.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Request quote",
   "message": "We don't cover that region.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Scan ticket",
   "message": "Ticket already scanned at 18:02.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Scan ticket",
   "message": "Invalid QR code.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Convert file",
   "message": "Conversion error: unsupported codec.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Send invoice",
   "message": "Customer e-mail address is missing.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Submit vote",
   "message": "Voting is closed.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Join call",
   "message": "The host has not let you in yet.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "שלח טופס",
   "message": "יש למלא את כל שדות החובה.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "הוסף כרטיס",
   "message": "מספר הכרטיס אינו תקין.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "הזמן משלוח",
   "message": "אין משלוחים לאזור שלך.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "הפעל קופון",
   "message": "הקופון כבר נוצל.",
   "want": "error"
  },
  {
   "list": 6,
   "button": "Order now",
   "message": "Order received! Arriving in 35 minutes.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Checkout",
   "message": "Step 1: delivery address",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Save card",
   "message": "Card ending 1881 saved.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Log workout",
   "message": "Workout logged: 5 km run.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Share album",
   "message": "Link copied. Anyone with the link can view.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Rate driver",
   "message": "Thanks for rating Sam.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Extend loan",
   "message": "Due date is now 14 June.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Activate SIM",
   "message": "SIM activated. It may take 10 minutes to connect.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Claim prize",
   "message": "Prize claimed! We'll post it this week.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Start stream",
   "message": "You're live.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Add funds",
   "message": "£20 added to your wallet.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Request quote",
   "message": "Quote: £480 per year.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Scan ticket",
   "message": "Valid ticket — seat 12B.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Convert file",
   "message": "song.mp3 ready to download.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Send invoice",
   "message": "Invoice e-mailed to the customer.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Submit vote",
   "message": "Vote recorded. Results are not public yet.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Join call",
   "message": "You joined the call. Your microphone is muted.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Snooze",
   "message": "Snoozed until tomorrow.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Remove from cart",
   "message": "Your cart is empty.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Delete account",
   "message": "Account deleted. We're sorry to see you go.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Clear history",
   "message": "Nothing to show yet.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Disconnect",
   "message": "Device is not connected.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Cancel order",
   "message": "Order cancelled. You have not been charged.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Toggle offline mode",
   "message": "Offline mode is on.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Weather",
   "message": "No rain expected today.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "Stock level",
   "message": "Only 4 left.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "שלח טופס",
   "message": "הטופס נשלח. תודה!",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "הוסף כרטיס",
   "message": "הכרטיס נוסף בהצלחה.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "מחק הודעה",
   "message": "ההודעה נמחקה ולא ניתן לשחזר אותה.",
   "want": "ok"
  },
  {
   "list": 6,
   "button": "השהה משלוח",
   "message": "המשלוח הושהה.",
   "want": "ok"
  }
 ],
 "structures": [
  {
   "name": "new <p> in a div",
   "html": "<div id=o></div>",
   "js": "const e=document.createElement(\"p\");e.textContent=M;o.appendChild(e);"
  },
  {
   "name": "text of an existing <span> replaced",
   "html": "<span id=o>Ready</span>",
   "js": "o.textContent=M;"
  },
  {
   "name": "text node data changed",
   "html": "<span id=o>Ready</span>",
   "js": "o.firstChild.data=M;"
  },
  {
   "name": "innerHTML with bold prefix",
   "html": "<div id=o></div>",
   "js": "o.innerHTML=\"<b>Payment:</b> \"+M;"
  },
  {
   "name": "hidden element shown (display)",
   "html": "<p id=o style=\"display:none\">Your card was declined.</p>",
   "js": "o.style.display=\"block\";"
  },
  {
   "name": "hidden attribute removed",
   "html": "<p id=o hidden>Your card was declined.</p>",
   "js": "o.hidden=false;"
  },
  {
   "name": "class toggled to show",
   "html": "<style>.h{display:none}</style><p id=o class=h>Your card was declined.</p>",
   "js": "o.classList.remove(\"h\");"
  },
  {
   "name": "alert()",
   "html": "",
   "js": "alert(M);"
  },
  {
   "name": "confirm() only",
   "html": "",
   "js": "confirm(M+\" Try another card?\");"
  },
  {
   "name": "native <dialog>.showModal()",
   "html": "<dialog id=o><p>Your card was declined.</p><button type=button>OK</button></dialog>",
   "js": "o.showModal();"
  },
  {
   "name": "button caption replaced",
   "html": "",
   "js": "b.textContent=\"Declined\";"
  },
  {
   "name": "button disabled + caption",
   "html": "",
   "js": "b.disabled=true;b.textContent=\"Payment declined\";"
  },
  {
   "name": "toast appended to body, removed after 3s",
   "html": "",
   "js": "const e=document.createElement(\"div\");e.textContent=M;document.body.appendChild(e);setTimeout(()=>e.remove(),3000);"
  },
  {
   "name": "toast removed after 300ms",
   "html": "",
   "js": "const e=document.createElement(\"div\");e.textContent=M;document.body.appendChild(e);setTimeout(()=>e.remove(),300);"
  },
  {
   "name": "message after 700ms (timer)",
   "html": "<div id=o></div>",
   "js": "setTimeout(()=>{o.textContent=M;},700);"
  },
  {
   "name": "message after fetch()",
   "html": "<div id=o></div>",
   "js": "fetch(\"/api\").then(r=>r.text()).then(()=>{o.textContent=M;});"
  },
  {
   "name": "spinner then message (1.2s)",
   "html": "<div id=o></div>",
   "js": "o.textContent=\"Processing…\";setTimeout(()=>{o.textContent=M;},1200);"
  },
  {
   "name": "spinner text, message after 2.5s",
   "html": "<div id=o></div>",
   "js": "o.textContent=\"Processing payment…\";setTimeout(()=>{o.textContent=M;},2500);"
  },
  {
   "name": "spinner element, message after 4s",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<span class=\"spinner\" aria-busy=\"true\"></span>';setTimeout(()=>{o.textContent=M;},4000);"
  },
  {
   "name": "two-stage: verifying 1s, charging 1.5s, then message",
   "html": "<div id=o></div>",
   "js": "o.textContent=\"Verifying card…\";setTimeout(()=>{o.textContent=\"Please wait\";setTimeout(()=>{o.textContent=M;},1500);},1000);"
  },
  {
   "name": "button disabled, message after 800ms (no spinner)",
   "html": "<div id=o></div>",
   "js": "b.disabled=true;setTimeout(()=>{o.textContent=M;b.disabled=false;},800);"
  },
  {
   "name": "aria-busy on button, fetch 300ms + timer 900ms",
   "html": "<div id=o></div>",
   "js": "b.setAttribute(\"aria-busy\",\"true\");fetch(\"/api\").then(()=>setTimeout(()=>{b.removeAttribute(\"aria-busy\");o.textContent=M;},900));"
  },
  {
   "name": "progress bar, message after 3s",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<progress></progress>';setTimeout(()=>{o.textContent=M;},3000);"
  },
  {
   "name": "input value set",
   "html": "<input id=o readonly aria-label=\"Status\" value=\"Ready\">",
   "js": "o.value=M;"
  },
  {
   "name": "title + status line",
   "html": "<div id=o></div>",
   "js": "document.title=\"Declined\";o.textContent=M;"
  },
  {
   "name": "table row added",
   "html": "<table><tbody id=o><tr><td>Order 1</td><td>Paid</td></tr></tbody></table>",
   "js": "o.insertAdjacentHTML(\"beforeend\",\"<tr><td>Order 2</td><td>Declined</td></tr>\");"
  },
  {
   "name": "inside shadow DOM",
   "html": "<div id=o></div>",
   "js": "const r=o.attachShadow({mode:\"open\"});const e=document.createElement(\"p\");e.textContent=M;r.appendChild(e);"
  },
  {
   "name": "::after content via class",
   "cssOnly": true,
   "html": "<style>.bad::after{content:\"Your card was declined.\"}</style><div id=o></div>",
   "js": "o.className=\"bad\";"
  },
  {
   "name": "aria-label only (icon)",
   "html": "<span id=o role=img aria-label=\"Ready\"></span>",
   "js": "o.setAttribute(\"aria-label\",M);"
  },
  {
   "name": "textarea log line",
   "html": "<textarea id=o readonly aria-label=\"Log\"></textarea>",
   "js": "o.value+=M;"
  },
  {
   "name": "iframe content",
   "html": "<iframe id=o title=\"Result\" srcdoc=\"<p>Ready</p>\"></iframe>",
   "js": "o.contentDocument.body.innerHTML=\"<p>\"+M+\"</p>\";"
  }
 ],
 "marks": [
  {
   "name": "no mark at all",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.innerHTML=\"<p>\"+M+\"</p>\";",
   "want": "either"
  },
  {
   "name": "class=\"error\"",
   "css": ".error{color:#b00020}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<p class=\"error\">'+M+\"</p>\";",
   "want": "error"
  },
  {
   "name": "class=\"error-message\" on container",
   "css": "",
   "html": "<div id=o class=\"error-message\"></div>",
   "js": "o.textContent=M;",
   "want": "error"
  },
  {
   "name": "role=\"alert\"",
   "css": "",
   "html": "<div id=o role=\"alert\"></div>",
   "js": "o.textContent=M;",
   "want": "error"
  },
  {
   "name": "aria-live=\"assertive\"",
   "css": "",
   "html": "<div id=o aria-live=\"assertive\"></div>",
   "js": "o.textContent=M;",
   "want": "error"
  },
  {
   "name": "role=\"status\" (polite)",
   "css": "",
   "html": "<div id=o role=\"status\"></div>",
   "js": "o.textContent=M;",
   "want": "either"
  },
  {
   "name": "id=\"error\"",
   "css": "",
   "html": "<p id=\"error\"></p>",
   "js": "document.getElementById(\"error\").textContent=M;",
   "want": "error"
  },
  {
   "name": "id=\"errorMessage\" hidden then shown",
   "css": "",
   "html": "<p id=\"errorMessage\" hidden>The quiz opens on Monday.</p>",
   "js": "document.getElementById(\"errorMessage\").hidden=false;",
   "want": "error"
  },
  {
   "name": "id=\"msg\" + inline red",
   "css": "",
   "html": "<p id=\"msg\"></p>",
   "js": "const e=document.getElementById(\"msg\");e.style.color=\"red\";e.textContent=M;",
   "want": "error"
  },
  {
   "name": "inline style color:red",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<span style=\"color:red\">'+M+\"</span>\";",
   "want": "error"
  },
  {
   "name": "inline style color:#d32f2f",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<p style=\"color:#d32f2f\">'+M+\"</p>\";",
   "want": "error"
  },
  {
   "name": "class text-danger (bootstrap colour)",
   "css": ".text-danger{color:rgb(220,53,69)}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<div class=\"text-danger\">'+M+\"</div>\";",
   "want": "error"
  },
  {
   "name": "class text-red-600 (tailwind colour)",
   "css": ".text-red-600{color:#dc2626}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<p class=\"text-red-600\">'+M+\"</p>\";",
   "want": "error"
  },
  {
   "name": "class is-danger notification (bulma)",
   "css": ".notification.is-danger{background:#f14668;color:#fff}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<div class=\"notification is-danger\">'+M+\"</div>\";",
   "want": "error"
  },
  {
   "name": "class warn, red via stylesheet",
   "css": ".warn{color:crimson;font-weight:bold}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<p class=\"warn\">'+M+\"</p>\";",
   "want": "error"
  },
  {
   "name": "red colour inherited from container",
   "css": "#o{color:#c62828}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML=\"<p>\"+M+\"</p>\";",
   "want": "error"
  },
  {
   "name": "pink box with red border",
   "css": ".box{background:#fdecea;border:1px solid #f5c6cb;padding:8px}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<div class=\"box\">'+M+\"</div>\";",
   "want": "error"
  },
  {
   "name": "class toast toast--bad",
   "css": ".toast--bad{background:#b71c1c;color:#fff}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<div class=\"toast toast--bad\">'+M+\"</div>\";",
   "want": "error"
  },
  {
   "name": "❌ prefix",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.textContent=\"❌ \"+M;",
   "want": "error"
  },
  {
   "name": "⚠ prefix",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.textContent=\"⚠️ \"+M;",
   "want": "error"
  },
  {
   "name": "prefix 'Error:'",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.textContent=\"Error: \"+M;",
   "want": "error"
  },
  {
   "name": "green colour (a success mark)",
   "css": "",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<p style=\"color:green\">'+M+\"</p>\";",
   "want": "ok"
  },
  {
   "name": "class=\"success\"",
   "css": ".success{color:#2e7d32}",
   "html": "<div id=o></div>",
   "js": "o.innerHTML='<p class=\"success\">'+M+\"</p>\";",
   "want": "ok"
  }
 ]
};
