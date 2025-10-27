import React, { useEffect, useState } from "react";
import ExpenseTracker from "./components/ExpenseTracker";
import localforage from "localforage";

import {
  auth,
  provider,
  signInWithPopup,
  signInWithRedirect,
  onAuthStateChanged,
  fbSignOut,
  db,
  doc,
  setDoc,
  serverTimestamp,
  collection,
  addDoc,
  getDocs,
  query,
  orderBy
  // NOTE: getDoc removed because firebaseClient doesn't export it
} from "./firebaseClient";

export default function App() {
  const [user, setUser] = useState(null);
  const [loadingAuth, setLoadingAuth] = useState(true);

  useEffect(() => {
    localforage.config({ name: "expense-tracker-kirubhakaran" });
  }, []);

  useEffect(() => {
    let mounted = true;
    let nullTimer = null;

    const unsub = onAuthStateChanged(
      auth,
      async (u) => {
        console.log("[Auth] onAuthStateChanged ->", u);
        if (!u) {
          clearTimeout(nullTimer);
          nullTimer = setTimeout(() => {
            if (!mounted) return;
            console.log("[Auth] treating as signed out");
            setUser(null);
            setLoadingAuth(false);
          }, 400);
          return;
        }

        clearTimeout(nullTimer);
        if (!mounted) return;
        setUser(u);
        setLoadingAuth(false);
        try {
          await ensureSettingsDocExists(u.uid);
          await uploadLocalExpensesDedupe(u.uid);
        } catch (err) {
          console.warn("post-login tasks failed", err);
        }
      },
      (err) => {
        console.error("[Auth] error", err);
        if (mounted) {
          setLoadingAuth(false);
        }
      }
    );

    return () => {
      mounted = false;
      clearTimeout(nullTimer);
      try {
        unsub();
      } catch (e) {}
    };
  }, []);

  const signIn = async () => {
    try {
      const res = await signInWithPopup(auth, provider);
      console.log("[Auth] signInWithPopup success", res?.user?.uid);
      if (auth.currentUser) {
        setUser(auth.currentUser);
        setLoadingAuth(false);
      }
    } catch (err) {
      console.warn("[Auth] signInWithPopup failed:", err);
      const shouldFallback =
        err?.code === "auth/popup-blocked" ||
        err?.code === "auth/operation-not-supported-in-this-environment";

      if (shouldFallback) {
        try {
          console.log("[Auth] Falling back to signInWithRedirect");
          await signInWithRedirect(auth, provider);
        } catch (redirectErr) {
          console.error("[Auth] signInWithRedirect failed:", redirectErr);
          alert("Sign-in failed. Try another browser.");
        }
      } else {
        alert("Sign-in failed: " + (err.message || String(err)));
      }
    }
  };

  const signOut = async () => {
    try {
      await fbSignOut(auth);
      setUser(null);
    } catch (e) {
      console.error("Sign out error", e);
    }
  };

  // NOTE:
  // firebaseClient does not export getDoc in your build — so we implement
  // a safe "exists?" check by listing the settings collection and
  // searching for 'prefs' document. This avoids overwriting categories.
  async function ensureSettingsDocExists(uid) {
    try {
      const settingsCol = collection(db, `users/${uid}/settings`);
      const snap = await getDocs(query(settingsCol, orderBy("__name__"))); // small query to list docs
      let prefsDoc = null;
      snap.forEach((d) => {
        if (d.id === "prefs") prefsDoc = d;
      });

      const shouldWriteDefaults = !prefsDoc || !prefsDoc.data() || !Array.isArray(prefsDoc.data().categories) || prefsDoc.data().categories.length === 0;

      if (shouldWriteDefaults) {
        const settingsRef = doc(db, `users/${uid}/settings/prefs`);
        await setDoc(
          settingsRef,
          {
            categories: [
              "Food - Morning",
              "Food - Afternoon",
              "Food - Evening",
              "Food - Miscellaneous",
              "Travel",
              "Entertainment",
              "Gym",
              "Other",
            ],
            fixedExpenses: {
              rent: 4800,
              mobile: 500,
              electricity: 1700,
              gym: 1500,
            },
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    } catch (e) {
      console.warn("ensureSettingsDocExists failed", e);
    }
  }

  // Upload local -> server dedupe (uses only getDocs/addDoc which your client exports)
  async function uploadLocalExpensesDedupe(uid) {
    try {
      const local = (await localforage.getItem("et_expenses")) || [];
      if (!local.length) return;

      const colRef = collection(db, `users/${uid}/expenses`);
      const snap = await getDocs(query(colRef, orderBy("date", "desc")));
      const serverList = [];
      snap.forEach((d) => {
        const x = d.data();
        serverList.push({
          date: x.date,
          category: x.category,
          amount: Number(x.amount || 0),
          description: x.description || "",
        });
      });

      const exists = (e) =>
        serverList.some(
          (s) =>
            s.date === e.date &&
            s.category === e.category &&
            Number(s.amount) === Number(e.amount) &&
            (s.description || "") === (e.description || "")
        );

      const toUpload = local.filter((e) => !exists(e));
      for (const e of toUpload) {
        await addDoc(colRef, {
          date: e.date,
          category: e.category,
          description: e.description || "",
          amount: Number(e.amount || 0),
          createdAt: serverTimestamp(),
          source: "local-merged",
        });
      }
      await localforage.setItem("et_expenses", []);
    } catch (e) {
      console.warn("uploadLocalExpensesDedupe failed", e);
    }
  }

  if (loadingAuth) {
    return (
      <div style={{ 
        display: 'flex', 
        justifyContent: 'center', 
        alignItems: 'center', 
        height: '100vh',
        fontSize: '18px',
        color: '#4f46e5',
        background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)'
      }}>
        <div style={{
          background: 'white',
          padding: '40px',
          borderRadius: '16px',
          boxShadow: '0 10px 40px rgba(0,0,0,0.2)'
        }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '48px', marginBottom: '16px' }}>💰</div>
            <div style={{ fontSize: '20px', fontWeight: 'bold', color: '#1f2937' }}>
              Loading Expense Tracker...
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div style={{ 
        minHeight: '100vh',
        background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px'
      }}>
        <div style={{ 
          maxWidth: '500px', 
          width: '100%',
          background: 'white',
          borderRadius: '24px',
          padding: '48px',
          boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          textAlign: 'center'
        }}>
          <div style={{ fontSize: '64px', marginBottom: '24px' }}>💰</div>
          
          <h1 style={{ 
            marginTop: 0, 
            color: '#1f2937',
            fontSize: '32px',
            fontWeight: 'bold',
            marginBottom: '16px'
          }}>
            Expense Tracker
          </h1>
          
          <p style={{ 
            color: '#6b7280',
            fontSize: '16px',
            lineHeight: '1.6',
            marginBottom: '32px'
          }}>
            Track your daily expenses, manage your budget, and achieve your financial goals. 
            Sign in with Google to sync your data across all devices.
          </p>

          <button
            onClick={signIn}
            style={{
              width: '100%',
              padding: "16px 24px",
              background: "#4f46e5",
              color: "#fff",
              borderRadius: 12,
              border: 0,
              cursor: "pointer",
              fontSize: '18px',
              fontWeight: 700,
              boxShadow: '0 4px 12px rgba(79, 70, 229, 0.4)',
              transition: 'all 0.3s',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '12px'
            }}
            onMouseOver={(e) => {
              e.currentTarget.style.background = '#4338ca';
              e.currentTarget.style.transform = 'translateY(-2px)';
              e.currentTarget.style.boxShadow = '0 6px 20px rgba(79, 70, 229, 0.5)';
            }}
            onMouseOut={(e) => {
              e.currentTarget.style.background = '#4f46e5';
              e.currentTarget.style.transform = 'translateY(0)';
              e.currentTarget.style.boxShadow = '0 4px 12px rgba(79, 70, 229, 0.4)';
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
              <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/>
              <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
              <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
              <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
            </svg>
            Sign in with Google
          </button>

          <div style={{
            marginTop: '24px',
            padding: '16px',
            background: '#f3f4f6',
            borderRadius: '12px',
            fontSize: '14px',
            color: '#6b7280'
          }}>
            <strong style={{ color: '#1f2937' }}>✨ Features:</strong>
            <ul style={{ 
              textAlign: 'left', 
              marginTop: '12px',
              marginBottom: 0,
              paddingLeft: '20px'
            }}>
              <li>Track daily expenses with categories</li>
              <li>Visualize spending with charts</li>
              <li>Sync across all devices</li>
              <li>Download reports as CSV</li>
              <li>Works offline</li>
            </ul>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* User Header with Sign Out */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 8,
          padding: 16,
          background: "#fff",
          borderBottom: '2px solid #e5e7eb',
          boxShadow: '0 1px 3px rgba(0,0,0,0.1)'
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          {user.photoURL && (
            <img
              src={user.photoURL}
              alt="avatar"
              style={{ width: 40, height: 40, borderRadius: 999 }}
            />
          )}
          <div>
            <div style={{ fontSize: 16, fontWeight: 600, color: '#1f2937' }}>
              {user.displayName}
            </div>
            <div style={{ fontSize: 12, color: '#6b7280' }}>
              {user.email}
            </div>
          </div>
        </div>
        <button 
          onClick={signOut} 
          style={{ 
            padding: "10px 20px",
            background: "#ef4444",
            color: "#fff",
            border: 0,
            borderRadius: 8,
            cursor: "pointer",
            fontWeight: 600,
            fontSize: '14px'
          }}
        >
          Sign out
        </button>
      </div>

      {/* Main Expense Tracker */}
      <ExpenseTracker user={user} />
    </div>
  );
}
