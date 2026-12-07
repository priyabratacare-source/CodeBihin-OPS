import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDc96h719OAZbHdLb6ox8I7BYQEx13lHzI",
  authDomain: "codebihin-ops.firebaseapp.com",
  projectId: "codebihin-ops",
  storageBucket: "codebihin-ops.firebasestorage.app",
  messagingSenderId: "883893719184",
  appId: "1:883893719184:web:6c9b0db8b3bd54c8104815"
};

const API_BASE_URL = "https://api.ops.codebihin.in";
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

const form = document.getElementById("login-form");
const emailInput = document.getElementById("email");
const passwordInput = document.getElementById("password");
const loginButton = document.getElementById("login-button");
const message = document.getElementById("auth-message");
const adminPanel = document.getElementById("admin-panel");
const adminEmail = document.getElementById("admin-email");
const adminRole = document.getElementById("admin-role");
const logoutButton = document.getElementById("logout-button");

document.getElementById("year").textContent = new Date().getFullYear();

function showMessage(text, type = "info") {
  message.textContent = text;
  message.dataset.type = type;
}

async function verifyAdministrator(user) {
  const token = await user.getIdToken();
  const response = await fetch(`${API_BASE_URL}/api/auth/me`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.ok || !result.admin) {
    throw new Error(result.error || "Administrator verification failed.");
  }
  return result.admin;
}

function showAdmin(admin) {
  form.hidden = true;
  adminPanel.hidden = false;
  adminEmail.textContent = admin.email || auth.currentUser?.email || "";
  adminRole.textContent = `Role: ${admin.role}`;
  showMessage("Your administrator account has been verified.", "success");
}

function showLogin() {
  form.hidden = false;
  adminPanel.hidden = true;
  passwordInput.value = "";
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginButton.disabled = true;
  loginButton.textContent = "Verifying…";
  showMessage("Signing in and checking administrator access…");
  try {
    const credential = await signInWithEmailAndPassword(
      auth,
      emailInput.value.trim(),
      passwordInput.value
    );
    const admin = await verifyAdministrator(credential.user);
    showAdmin(admin);
  } catch (error) {
    console.error("OPS sign-in error:", error);
    if (auth.currentUser) await signOut(auth);
    showLogin();
    const friendly = error.code === "auth/invalid-credential"
      ? "Email or password is incorrect."
      : error.code === "auth/too-many-requests"
        ? "Too many attempts. Please wait and try again."
        : error.message || "Sign-in failed. Please try again.";
    showMessage(friendly, "error");
  } finally {
    loginButton.disabled = false;
    loginButton.innerHTML = 'Sign in securely <span>→</span>';
  }
});

logoutButton.addEventListener("click", async () => {
  await signOut(auth);
  showLogin();
  showMessage("You have signed out.");
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    showLogin();
    return;
  }
  try {
    const admin = await verifyAdministrator(user);
    showAdmin(admin);
  } catch (error) {
    console.warn("Saved session is not an authorised OPS administrator:", error.message);
    await signOut(auth);
    showLogin();
    showMessage("This account is not authorised for CodeBihin OPS. Contact the system administrator.", "error");
  }
});