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
