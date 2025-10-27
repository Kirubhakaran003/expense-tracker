import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";

import {
  getFirestore,
  enableIndexedDbPersistence,
  collection,
  doc,
  addDoc,
  setDoc,
  deleteDoc,
  getDocs,
  query,
  orderBy,
  onSnapshot,
  serverTimestamp,
} from "firebase/firestore";


// For Firebase JS SDK v7.20.0 and later, measurementId is optional
const firebaseConfig = {
  apiKey: "AIzaSyBgx3dvrx9ob6KimrbM5HZ5tNPXFHz037E",
  authDomain: "expense-tracker-kirubhakaran.firebaseapp.com",
  projectId: "expense-tracker-kirubhakaran",
  storageBucket: "expense-tracker-kirubhakaran.firebasestorage.app",
  messagingSenderId: "76717256399",
  appId: "1:76717256399:web:575ba607bac1193ad811ba",
  measurementId: "G-XTC9Y5X4BE"
};



// Initialize Firebase
const app = initializeApp(firebaseConfig);

// after const app = initializeApp(firebaseConfig);
console.log('Firebase projectId:', app.options?.projectId, 'auth domain:', app.options?.authDomain);


// Auth & Firestore
const auth = getAuth(app);
const db = getFirestore(app);
enableIndexedDbPersistence(db).catch(() => {});

// Google provider
const provider = new GoogleAuthProvider();

export {
  auth,
  provider,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  signOut as fbSignOut,
  onAuthStateChanged,
  db,
  collection,
  doc,
  addDoc,
  setDoc,
  deleteDoc,
  getDocs,
  query,
  orderBy,
  onSnapshot,
  serverTimestamp,
};
