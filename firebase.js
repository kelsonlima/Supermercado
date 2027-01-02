"use strict";

const admin = require("firebase-admin");

function getFirebaseApp() {
  if (admin.apps.length) return admin.app();
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey = process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    return admin.initializeApp({ projectId: projectId || "demo-paleta" });
  }
  if (!projectId || !clientEmail || !privateKey) return null;
  return admin.initializeApp({
    credential: admin.credential.cert({ projectId, clientEmail, privateKey }),
    ...(process.env.FIREBASE_STORAGE_BUCKET ? { storageBucket: process.env.FIREBASE_STORAGE_BUCKET } : {})
  });
}

function isFirebaseConfigured() {
  return Boolean(getFirebaseApp());
}

async function verifyIdToken(idToken) {
  const app = getFirebaseApp();
  if (!app) {
    const error = new Error("Firebase não está configurado no servidor.");
    error.code = "FIREBASE_NOT_CONFIGURED";
    throw error;
  }
  if (typeof idToken !== "string" || idToken.length < 20 || idToken.length > 10000) {
    const error = new Error("Token Firebase inválido.");
    error.code = "INVALID_ARGUMENT";
    throw error;
  }
  return admin.auth(app).verifyIdToken(idToken, true);
}

module.exports = { getFirebaseApp, isFirebaseConfigured, verifyIdToken };
