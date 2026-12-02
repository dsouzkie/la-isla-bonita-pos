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

    // 1b. Send festive Jingle Rock 2026 Pre-Order confirmation email (safe template)
    if (data.action === "sendPreorderEmail" && data.to && data.pickupPin) {
      const items = Array.isArray(data.items) ? data.items : [];
      const rows = items.map(function (it) {
        return (
          '<tr>' +
          '<td style="padding:8px 0;border-bottom:1px solid #EFE4D6;color:#2B1914;">' +
          (it.name || "") + " (" + (it.size_label || "") + ") &times; " + (it.qty || 1) +
          "</td>" +
          '<td style="padding:8px 0;border-bottom:1px solid #EFE4D6;text-align:right;font-weight:700;color:#2B1914;">&#8377;' +
          (it.line_total || 0) +
          "</td>" +
          "</tr>"
        );
      }).join("");

      const html =
        '<div style="font-family:Georgia,serif;max-width:540px;margin:0 auto;background:#FFFDF9;border:1px solid #E5D4C0;border-radius:16px;overflow:hidden;">' +
        '<div style="background:#3B1C1A;color:#FFFDF9;padding:24px;text-align:center;">' +
        '<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4AF37;font-weight:700;">La Isla Bonita &times; Marcelino\'s</div>' +
        '<h1 style="margin:6px 0 0;font-size:24px;">Pre-Order Received! &#127876;</h1>' +
        '<div style="font-size:12px;color:#F3E5D0;margin-top:4px;">Jingle Rock 2026 &middot; 18 December 2026 &middot; St. John\'s Medical College &amp; Hospital</div>' +
        "</div>" +
        '<div style="padding:24px;font-family:Arial,sans-serif;color:#2B1914;">' +
        '<p style="margin:0 0 14px;font-size:14px;">Hi <strong>' + (data.customerName || "Friend") + "</strong>,</p>" +
        '<p style="margin:0 0 18px;font-size:14px;line-height:1.5;">Thank you for pre-ordering Marcelino\'s festive cakes with <strong>La Isla Bonita</strong>! Please keep your 4-digit Pickup PIN handy for collection on <strong>18 December</strong>.</p>' +
        '<div style="background:#3B1C1A;color:#FFFDF9;border-radius:14px;padding:18px;text-align:center;margin-bottom:20px;">' +
        '<div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#D4AF37;font-weight:700;">Your 4-Digit Pickup PIN</div>' +
        '<div style="font-family:monospace;font-size:40px;font-weight:900;letter-spacing:10px;margin:6px 0;">' + data.pickupPin + "</div>" +
        '<div style="font-size:12px;color:#F3E5D0;">Order ID: <strong>' + (data.orderId || "") + "</strong></div>" +
        "</div>" +
        '<table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">' + rows + "</table>" +
        '<div style="background:#F7EFE4;border-radius:12px;padding:14px;font-size:13px;line-height:1.8;">' +
        '<div>Order Total (after 10% off): <strong>&#8377;' + (data.discountedTotal || 0) + "</strong></div>" +
        '<div style="color:#1B5E20;">20% Advance Paid: <strong>&#8377;' + (data.advancePaid || 0) + "</strong></div>" +
        '<div style="color:#8B1E24;font-size:15px;font-weight:700;">80% Balance Due at Pickup: &#8377;' + (data.balanceDue || 0) + "</div>" +
        "</div>" +
        '<p style="margin:20px 0 6px;font-size:13px;text-align:center;color:#5A463B;">Wishing you a joyful Merry Christmas! &#10024;<br/>Questions? Call or WhatsApp <strong>+91 7829000325</strong></p>' +
        '<p style="margin:0;font-size:11px;text-align:center;color:#8C7365;">La Isla Bonita &middot; Marcelino\'s — A Dad\'s Love in Every Bite</p>' +
        "</div></div>";

      GmailApp.sendEmail(
        data.to,
        "Your Jingle Rock 2026 Cake Pre-Order PIN: " + data.pickupPin + " — La Isla Bonita",
        "Thank you for your pre-order! Order ID: " + (data.orderId || "") + " | Pickup PIN: " + data.pickupPin + " | Balance Due on 18 Dec: Rs." + (data.balanceDue || 0),
        { name: "La Isla Bonita", htmlBody: html }
      );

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
