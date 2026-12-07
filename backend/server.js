require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const multer = require("multer");
const { google } = require("googleapis");
const { Readable } = require("stream");
const crypto = require("crypto");
const admin = require("firebase-admin");

const app = express();
const PORT = process.env.PORT || 3000;
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",").map((value) => value.trim()).filter(Boolean);

let firebaseReady = false;
let serviceAccount;
try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured");
  serviceAccount = JSON.parse(raw);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  firebaseReady = true;
} catch (error) {
  console.error("Firebase Admin initialization failed:", error.message);
  process.exit(1);
}

const db = admin.firestore();
const driveRootId = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || "";
const oauthClientId = process.env.GOOGLE_OAUTH_CLIENT_ID || "";
const oauthClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET || "";
const oauthRedirectUri = process.env.GOOGLE_OAUTH_REDIRECT_URI || "";
const oauthConfigured = Boolean(oauthClientId && oauthClientSecret && oauthRedirectUri);
const oauth2Client = new google.auth.OAuth2(oauthClientId, oauthClientSecret, oauthRedirectUri);
const drive = google.drive({ version: "v3", auth: oauth2Client });
const driveTokenRef = db.collection("system").doc("googleDriveOAuth");
async function loadDriveCredentials() {
  const snap = await driveTokenRef.get();
  if (!snap.exists || !snap.data().refresh_token) {
    const error = new Error("Connect the central CodeBihin Google account first.");
    error.code = "DRIVE_NOT_CONNECTED";
    throw error;
  }
  oauth2Client.setCredentials(snap.data());
}
oauth2Client.on("tokens", tokens => {
  driveTokenRef.set(tokens, { merge: true }).catch(error => console.error("OAuth token refresh save failed:", error.message));
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 }
});

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  }
}));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true, service: "CodeBihin OPS API", status: "online",
    firebase: firebaseReady, driveConfigured: Boolean(driveRootId && oauthConfigured), oauthConfigured,
    timestamp: new Date().toISOString()
  });
});

async function requireAdmin(req, res, next) {
  try {
    const match = (req.headers.authorization || "").match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ ok: false, error: "Authentication required" });
    const decoded = await admin.auth().verifyIdToken(match[1]);
    const snap = await db.collection("admins").doc(decoded.uid).get();
    if (!snap.exists) return res.status(403).json({ ok: false, error: "Administrator access not assigned" });
    const data = snap.data();
    if (data.active !== true) return res.status(403).json({ ok: false, error: "Administrator account is inactive" });
    req.user = {
      uid: decoded.uid, email: decoded.email || null,
      role: data.role || "viewer",
      permissions: Array.isArray(data.permissions) ? data.permissions : []
    };
    next();
  } catch (error) {
    console.error("Admin authentication failed:", error.message);
    return res.status(401).json({ ok: false, error: "Invalid or expired authentication token" });
  }
}

async function requireDrive(req, res, next) {
  if (!driveRootId) return res.status(503).json({ ok: false, error: "Google Drive workspace folder is not configured in Render." });
  if (!oauthConfigured) return res.status(503).json({ ok: false, error: "Google OAuth credentials are missing in Render." });
  try { await loadDriveCredentials(); next(); }
  catch (error) {
    if (error.code === "DRIVE_NOT_CONNECTED") return res.status(503).json({ ok: false, error: error.message, connectRequired: true });
    next(error);
  }
}

async function assertInWorkspace(fileId) {
  let currentId = fileId;
  for (let depth = 0; depth < 25; depth += 1) {
    if (currentId === driveRootId) return true;
    const result = await drive.files.get({
      fileId: currentId, fields: "id,parents,trashed"
    });
    if (result.data.trashed) throw new Error("File not found in workspace");
    const parents = result.data.parents || [];
    if (!parents.length) break;
    currentId = parents[0];
  }
  throw new Error("Requested item is outside the CodeBihin Drive workspace");
}

app.get("/api/google/oauth/status", requireAdmin, async (_req, res) => {
  const snap = await driveTokenRef.get();
  const data = snap.exists ? snap.data() : {};
  res.json({ ok: true, configured: oauthConfigured, connected: Boolean(data.refresh_token), account: data.account_email || null });
});
app.get("/api/google/oauth/start", requireAdmin, async (req, res) => {
  if (!oauthConfigured) return res.status(503).json({ ok: false, error: "OAuth Client ID, Secret or Redirect URI is missing in Render." });
  try {
    const state = crypto.randomBytes(32).toString("hex");
    await db.collection("googleOAuthStates").doc(state).set({
      uid: req.user.uid, expiresAt: Date.now() + 10 * 60 * 1000,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    const url = oauth2Client.generateAuthUrl({
      access_type: "offline", prompt: "consent",
      scope: ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/userinfo.email"],
      state
    });
    res.json({ ok: true, url });
  } catch (error) {
    console.error("OAuth start error:", error.response?.data || error.message);
    res.status(500).json({ ok: false, error: "Could not start Google authorisation. Check Render logs." });
  }
});
app.get("/api/google/oauth/callback", async (req, res) => {
  const frontend = (allowedOrigins.find(origin => origin.includes("ops.codebihin.in")) || "https://ops.codebihin.in").replace(/\/$/, "");
  const state = String(req.query.state || "");
  const code = String(req.query.code || "");
  if (req.query.error) return res.redirect(frontend + "/?drive=cancelled");
  if (!state || !code) return res.status(400).send("Missing Google OAuth response parameters.");
  try {
    const stateRef = db.collection("googleOAuthStates").doc(state);
    const stateSnap = await stateRef.get();
    if (!stateSnap.exists || stateSnap.data().expiresAt < Date.now()) return res.status(400).send("OAuth session expired. Return to OPS and connect again.");
    await stateRef.delete();
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);
    const profile = await google.oauth2({ version: "v2", auth: oauth2Client }).userinfo.get();
    if (!tokens.refresh_token) return res.status(400).send("Google did not return a refresh token. Remove the previous CodeBihin OPS permission from your Google Account and retry.");
    await driveTokenRef.set({
      ...tokens, account_email: profile.data.email || null,
      connected_by_uid: stateSnap.data().uid,
      connected_at: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    res.redirect(frontend + "/?drive=connected");
  } catch (error) {
    console.error("OAuth callback error:", error.response?.data || error.message);
    res.status(500).send("Google Drive connection failed. Check Render logs.");
  }
});

app.get("/api/auth/me", requireAdmin, (req, res) => {
  res.json({ ok: true, admin: req.user });
});

app.get("/api/drive/items", requireAdmin, requireDrive, async (req, res, next) => {
  try {
    const folderId = String(req.query.folderId || driveRootId);
    await assertInWorkspace(folderId);
    const result = await drive.files.list({
      q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
      pageSize: 100,
      orderBy: "folder,name",
      fields: "files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,parents,owners(displayName,emailAddress))"
    });
    res.json({ ok: true, items: result.data.files || [], folderId });
  } catch (error) { next(error); }
});

app.get("/api/drive/search", requireAdmin, requireDrive, async (req, res, next) => {
  try {
    const term = String(req.query.q || "").trim().slice(0, 100);
    if (term.length < 2) return res.json({ ok: true, items: [] });
    const escaped = term.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    const result = await drive.files.list({
      q: "fullText contains '" + escaped + "' and trashed = false",
      corpora: "user", pageSize: 100, orderBy: "modifiedTime desc",
      fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,parents,owners(displayName,emailAddress))"
    });
    const items = [];
    for (const item of result.data.files || []) {
      try { await assertInWorkspace(item.id); items.push(item); }
      catch (_) { /* Ignore files outside the CBD workspace. */ }
      if (items.length >= 100) break;
    }
    res.json({ ok: true, items });
  } catch (error) { next(error); }
});

app.post("/api/drive/folders", requireAdmin, requireDrive, async (req, res, next) => {
  try {
    const name = String(req.body.name || "").trim();
    const parentId = String(req.body.parentId || driveRootId);
    if (!name || name.length > 120) return res.status(400).json({ ok: false, error: "Enter a folder name (up to 120 characters)." });
    await assertInWorkspace(parentId);
    const result = await drive.files.create({
      requestBody: { name, mimeType: "application/vnd.google-apps.folder", parents: [parentId] },
      fields: "id,name,mimeType,modifiedTime,parents"
    });
    res.status(201).json({ ok: true, item: result.data });
  } catch (error) { next(error); }
});

app.post("/api/drive/upload", requireAdmin, requireDrive, upload.single("file"), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: "Choose a file to upload." });
    const parentId = String(req.body.parentId || driveRootId);
    await assertInWorkspace(parentId);
    const result = await drive.files.create({
      requestBody: { name: req.file.originalname, parents: [parentId] },
      media: { mimeType: req.file.mimetype || "application/octet-stream", body: Readable.from(req.file.buffer) },
      fields: "id,name,mimeType,size,modifiedTime,webViewLink,thumbnailLink,parents"
    });
    res.status(201).json({ ok: true, item: result.data });
  } catch (error) { next(error); }
});

async function streamDriveFile(req, res, disposition) {
  await assertInWorkspace(req.params.fileId);
  const meta = await drive.files.get({ fileId: req.params.fileId, fields: "name,mimeType" });
  const media = await drive.files.get(
    { fileId: req.params.fileId, alt: "media" },
    { responseType: "stream" }
  );
  res.setHeader("Content-Type", meta.data.mimeType || "application/octet-stream");
  res.setHeader("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(meta.data.name || "file")}`);
  media.data.on("error", (error) => {
    console.error("Drive stream failed:", error.message);
    if (!res.headersSent) res.status(502).json({ ok: false, error: "Unable to read this file from Drive." });
    else res.destroy(error);
  });
  media.data.pipe(res);
}

app.get("/api/drive/files/:fileId/preview", requireAdmin, requireDrive, async (req, res, next) => {
  try { await streamDriveFile(req, res, "inline"); } catch (error) { next(error); }
});
app.get("/api/drive/files/:fileId/download", requireAdmin, requireDrive, async (req, res, next) => {
  try { await streamDriveFile(req, res, "attachment"); } catch (error) { next(error); }
});

app.use((err, _req, res, _next) => {
  const googleMessage = err.response?.data?.error?.message || err.errors?.[0]?.message;
  const googleReason = err.response?.data?.error?.errors?.[0]?.reason;
  console.error("API error:", {
    message: err.message,
    code: err.code,
    status: err.response?.status,
    googleMessage,
    googleReason
  });
  if (err.message === "Origin not allowed by CORS") return res.status(403).json({ ok: false, error: "Origin not allowed. Check the Render ALLOWED_ORIGINS setting." });
  if (err.code === "LIMIT_FILE_SIZE") return res.status(413).json({ ok: false, error: "Maximum upload size is 25 MB per file." });
  if (err.code === "LIMIT_UNEXPECTED_FILE") return res.status(400).json({ ok: false, error: "Unexpected upload field. Please choose the file using the OPS upload button." });
  if (googleReason === "storageQuotaExceeded" || /storage quota/i.test(googleMessage || "")) {
    return res.status(507).json({ ok: false, error: "Google Drive storage quota blocked this upload. The service account cannot store more files in this Drive location; use a Shared Drive or user-authorised Drive storage." });
  }
  if (err.response?.status === 403 || err.code === 403) {
    return res.status(403).json({ ok: false, error: googleMessage || "Google Drive denied this operation. Check that the CodeBihin service account has Editor access to the CBD folder and that the Drive API is enabled." });
  }
  if (err.response?.status === 404 || err.code === 404) return res.status(404).json({ ok: false, error: "Drive item not found or not accessible." });
  if (googleMessage) return res.status(502).json({ ok: false, error: googleMessage });
  return res.status(500).json({ ok: false, error: "Upload failed on the server. Check the Render logs for the detailed Google Drive error." });
});

app.listen(PORT, () => {
  console.log(`CodeBihin OPS API listening on port ${PORT}`);
  console.log("Firebase Admin SDK connected");
  console.log(driveRootId ? "Google Drive workspace folder configured" : "Google Drive root folder ID is not configured");
  console.log(oauthConfigured ? "Google OAuth client configured" : "Google OAuth client missing");
});
