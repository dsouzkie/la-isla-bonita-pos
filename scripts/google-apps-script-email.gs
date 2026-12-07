/**
 * La Isla Bonita — Google Apps Script Email Relay (Free Gmail Sender)
 *
 * SETUP (2 minutes):
 * 1. Go to https://script.google.com -> New Project -> name it "La Isla Bonita Emailer"
 * 2. Delete everything in Code.gs and paste this file.
 * 3. Click Deploy -> New deployment -> Type: Web app
 *    - Execute as: Me
 *    - Who has access: Anyone
 * 4. Click Deploy -> Authorize your Gmail -> Copy the Web App URL (ends in /exec)
 * 5. Paste that URL into GOOGLE_APPS_SCRIPT_URL in Cloudflare & .env.local
 */

const SHARED_SECRET = ""; // Optional: set a secret string matching GOOGLE_APPS_SCRIPT_SECRET

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);

    // Optional: Save payment screenshot to Google Drive (public view link)
    if (data.action === "uploadScreenshot" && data.imageBase64) {
      const cleanB64 = data.imageBase64.indexOf(",") >= 0
        ? data.imageBase64.split(",")[1]
        : data.imageBase64;
      const bytes = Utilities.base64Decode(cleanB64);
      const mime = data.mimeType || "image/jpeg";
      const fileName = (data.fileName || ("JR_" + Date.now())) + ".jpg";
      const blob = Utilities.newBlob(bytes, mime, fileName);

      const folderName = "La Isla Bonita Pre-Order Screenshots";
      const folders = DriveApp.getFoldersByName(folderName);
      const folder = folders.hasNext()
        ? folders.next()
        : DriveApp.createFolder(folderName);

      const file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

      return ContentService.createTextOutput(
        JSON.stringify({
          ok: true,
          url: "https://lh3.googleusercontent.com/d/" + file.getId(),
          driveUrl: file.getUrl(),
        })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    // 1b. Send Jingle Rock 2026 Pre-Order email:
    //     - "sendPreorderEmail"         -> Provisional Acknowledgment (pending 24h screenshot review)
    //     - "sendPreorderVerifiedEmail" -> Official Verified & Confirmed email (sent automatically on Admin Approve)
    if (
      (data.action === "sendPreorderEmail" || data.action === "sendPreorderVerifiedEmail") &&
      data.to &&
      data.pickupPin
    ) {
      const isVerified = data.action === "sendPreorderVerifiedEmail";
      const items = Array.isArray(data.items) ? data.items : [];
      const rows = items.map(function (it) {
        return (
          '<tr>' +
          '<td style="padding:8px 0;border-bottom:1px solid #EFE4D6;color:#2B1914;">' +
          (it.name || "") + (it.size_label ? " (" + it.size_label + ")" : "") + " &times; " + (it.qty || 1) +
          "</td>" +
          '<td style="padding:8px 0;border-bottom:1px solid #EFE4D6;text-align:right;font-weight:700;color:#2B1914;">&#8377;' +
          (it.line_total || 0) +
          "</td>" +
          "</tr>"
        );
      }).join("");

      const mapsUrl =
        "https://www.google.com/maps/place/St.+John's+Medical+College+Hospital/@12.9295368,77.6186969,17z";
      const waUrl =
        "https://api.whatsapp.com/send?phone=917829000325";

      const statusBanner = isVerified
        ? '<div style="background:#E8F5E9;border:1.5px solid #2E7D32;border-radius:12px;padding:14px;margin-bottom:18px;font-size:13px;line-height:1.5;color:#1B5E20;">' +
          '<strong>&#9989; Order Officially Verified &amp; Confirmed</strong><br/>' +
          'Your payment has been verified and your festive cakes are locked in. Show your 4-digit Pickup PIN at the <strong>La Isla Bonita Stall</strong> on <strong>18 December 2026</strong> to collect your order.' +
          "</div>"
        : '<div style="background:#FFF8E1;border:1.5px solid #D97706;border-radius:12px;padding:14px;margin-bottom:18px;font-size:13px;line-height:1.5;color:#78350F;">' +
          '<strong>Provisional Acknowledgment &mdash; Pending Verification</strong><br/>' +
          'This is a provisional receipt only and is <strong>not valid for pickup until verified</strong>. Our team will review your payment screenshot and send your official Confirmation Email within <strong>24 hours</strong>.' +
          "</div>";

      const headerTitle = isVerified
        ? "Order Verified &amp; Confirmed"
        : "Provisional Pre-Order Received";

      const introLine = isVerified
        ? 'Great news! Your cake pre-order with <strong>La Isla Bonita &times; Marcelino\'s</strong> is now <strong>officially confirmed</strong> for pickup on <strong>18 December 2026</strong>.'
        : 'Thank you for pre-ordering Marcelino\'s festive cakes with <strong>La Isla Bonita</strong>! We have received your request and payment screenshot for review.';

      const html =
        '<div style="font-family:Georgia,serif;max-width:540px;margin:0 auto;background:#FFFDF9;border:1px solid #E5D4C0;border-radius:16px;overflow:hidden;">' +
        '<div style="background:' + (isVerified ? "#1B4332" : "#3B1C1A") + ';color:#FFFDF9;padding:24px;text-align:center;">' +
        '<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4AF37;font-weight:700;">La Isla Bonita &times; Marcelino\'s</div>' +
        '<div style="display:inline-block;margin-top:8px;padding:4px 10px;border-radius:999px;background:rgba(212,175,55,0.2);border:1px solid rgba(212,175,55,0.6);font-size:10px;letter-spacing:1px;text-transform:uppercase;color:#F8E192;font-weight:800;">Special Stock Release &middot; 5% OFF Christmas Sale (Limited Time Pre-Order &middot; Pickup Only)</div>' +
        '<h1 style="margin:8px 0 0;font-size:23px;">' + headerTitle + "</h1>" +
        '<div style="font-size:12px;color:#F3E5D0;margin-top:4px;">La Isla Bonita Stall &middot; Jingle Rock 2026 &middot; 18 December 2026</div>' +
        "</div>" +
        '<div style="padding:24px;font-family:Arial,sans-serif;color:#2B1914;">' +
        '<p style="margin:0 0 12px;font-size:14px;">Hi <strong>' + (data.customerName || "Friend") + "</strong>,</p>" +
        '<p style="margin:0 0 16px;font-size:14px;line-height:1.5;">' + introLine + "</p>" +
        statusBanner +
        '<div style="background:#3B1C1A;color:#FFFDF9;border-radius:14px;padding:18px;text-align:center;margin-bottom:18px;">' +
        '<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4AF37;font-weight:700;">Your 4-Digit Pickup PIN</div>' +
        '<div style="font-family:monospace;font-size:40px;font-weight:900;letter-spacing:10px;margin:6px 0;">' + data.pickupPin + "</div>" +
        '<div style="font-size:12px;color:#F3E5D0;">Order ID: <strong>' + (data.orderId || "") + "</strong></div>" +
        "</div>" +
        '<div style="background:#FFF8EE;border:1px solid #E5D4C0;border-radius:12px;padding:14px;font-size:13px;line-height:1.7;margin-bottom:18px;">' +
        '<div style="font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#8B1E24;font-weight:800;margin-bottom:6px;">&#128205; Pickup &amp; Event Details</div>' +
        '<div><strong>Stall:</strong> La Isla Bonita Stall</div>' +
        '<div><strong>Event:</strong> Jingle Rock 2026</div>' +
        '<div><strong>Date:</strong> 18 December 2026</div>' +
        '<div><strong>Venue:</strong> St. John\'s Medical College and Hospital</div>' +
        '<div style="margin-top:10px;"><a href="' + mapsUrl + '" style="display:inline-block;background:#3B1C1A;color:#FFFDF9;text-decoration:none;font-weight:700;font-size:12px;padding:9px 14px;border-radius:8px;">&#128506; Open Venue in Google Maps</a></div>' +
        "</div>" +
        '<table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">' + rows + "</table>" +
        '<div style="background:#F7EFE4;border-radius:12px;padding:14px;font-size:13px;line-height:1.8;">' +
        '<div>Order Total (Special Stock Release · 5% OFF Christmas Sale): <strong>&#8377;' + (data.discountedTotal || 0) + "</strong></div>" +
        '<div style="color:#1B5E20;">20% Advance Paid: <strong>&#8377;' + (data.advancePaid || 0) + "</strong></div>" +
        '<div style="color:#8B1E24;font-size:15px;font-weight:700;">80% Balance Due at Pickup: &#8377;' + (data.balanceDue || 0) + "</div>" +
        "</div>" +
        '<div style="text-align:center;margin-top:20px;">' +
        '<p style="margin:0 0 10px;font-size:13px;color:#5A463B;">Wishing you a joyful Merry Christmas! &#10024;<br/>Questions or more orders? Call or WhatsApp <strong>+91 7829000325</strong></p>' +
        '<a href="' + waUrl + '" style="display:inline-block;background:#25D366;color:#FFFFFF;text-decoration:none;font-weight:800;font-size:13px;padding:11px 20px;border-radius:10px;">&#128172; WhatsApp Us for Orders &amp; Questions</a>' +
        "</div>" +
        '<p style="margin:16px 0 0;font-size:11px;text-align:center;color:#8C7365;">La Isla Bonita &middot; Marcelino\'s &mdash; A Dad\'s Love in Every Bite</p>' +
        "</div></div>";

      const subject = isVerified
        ? "Order Confirmed - Pickup PIN: " + data.pickupPin + " (" + (data.orderId || "") + ") - La Isla Bonita"
        : "Provisional Pre-Order Acknowledgment (" + (data.orderId || "") + ") - La Isla Bonita";

      const plain = isVerified
        ? "Your La Isla Bonita cake pre-order is confirmed! Order ID: " + (data.orderId || "") + " | Pickup PIN: " + data.pickupPin + " | La Isla Bonita Stall, Jingle Rock 2026, 18 Dec | Balance Due: Rs." + (data.balanceDue || 0)
        : "Provisional acknowledgment (pending screenshot verification within 24 hours). Order ID: " + (data.orderId || "") + " | PIN: " + data.pickupPin + " | Not valid for pickup until your official confirmation email is sent.";

      GmailApp.sendEmail(data.to, subject, plain, {
        name: "La Isla Bonita",
        htmlBody: html,
      });

      return ContentService.createTextOutput(
        JSON.stringify({ ok: true, sent: true })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    if (SHARED_SECRET && data.secret !== SHARED_SECRET) {
      return ContentService.createTextOutput(
        JSON.stringify({ sent: false, error: "Unauthorized secret" })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    const options = {
      name: "La Isla Bonita",
      htmlBody: data.html || "",
    };

    if (data.pdfBase64 && data.attachmentName) {
      const pdfBytes = Utilities.base64Decode(data.pdfBase64);
      const pdfBlob = Utilities.newBlob(
        pdfBytes,
        "application/pdf",
        data.attachmentName
      );
      options.attachments = [pdfBlob];
    }

    GmailApp.sendEmail(
      data.to,
      data.subject || "Your La Isla Bonita Invoice",
      "Please view this email in an HTML-compatible client.",
      options
    );

    return ContentService.createTextOutput(
      JSON.stringify({ sent: true })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ sent: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}
