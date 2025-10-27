// Full file — same as previous version I sent, but with the category-migration using
// getDocs + setDoc (no 'where' or 'writeBatch' imports).
import React, { useEffect, useState, useCallback, useRef } from "react";
import localforage from "localforage";
import { DayPicker } from "react-day-picker";
import "react-day-picker/dist/style.css";

import {
  PieChart, Pie, Cell, ResponsiveContainer, Tooltip,
  LineChart, Line, CartesianGrid, XAxis, YAxis, Legend
} from "recharts";

import {
  Plus, Trash2, DollarSign, TrendingDown, TrendingUp, Wallet,
  Download, Calendar, ChevronLeft, ChevronRight, Share2, Cloud, CloudOff
} from "lucide-react";

import {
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
  serverTimestamp
  // NOTE: removed where, writeBatch, getDoc imports
} from "../firebaseClient";

/* -------------------------
   Utilities
   ------------------------- */

// normalize to YYYY-MM-DD (force UTC midnight) to avoid timezone shifts.
function isoDateUTC(date) {
  if (!date) return new Date().toISOString().split("T")[0];
  if (typeof date === "string") {
    const d = new Date(date + "T00:00:00Z");
    return d.toISOString().split("T")[0];
  }
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  return d.toISOString().split("T")[0];
}

// small debounce for callbacks
function useDebouncedCallback(fn, delay, deps = []) {
  const timeoutRef = useRef(null);
  useEffect(() => () => clearTimeout(timeoutRef.current), deps);
  return (...args) => {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => fn(...args), delay);
  };
}

/* -------------------------
   Component
   ------------------------- */

export default function ExpenseTracker({ user }) {
  console.log("[ExpenseTracker] mounting / render", user?.email || null);

  // UI + data
  const [syncError, setSyncError] = useState(null);
  const [salary, setSalary] = useState(15000);
  const [additionalIncome, setAdditionalIncome] = useState(0);
  const [expenses, setExpenses] = useState([]); // canonical list (server OR local)
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [viewMode, setViewMode] = useState("month"); // "day" or "month"

  // categories
  const [categories, setCategories] = useState([
    "Food - Morning",
    "Food - Afternoon",
    "Food - Evening",
    "Food - Miscellaneous",
    "Travel",
    "Entertainment",
    "Gym",
    "Other"
  ]);
  const [newCategoryName, setNewCategoryName] = useState("");

  // fixed monthly items - keep order stable using fixedOrder below
  const [fixedExpenses, setFixedExpenses] = useState({
    rent: 4800,
    mobile: 500,
    electricity: 1700,
    gym: 1500
  });
  // fixed savings (user-defined monthly saving that reduces "available" money)
  const [fixedSavings, setFixedSavings] = useState(0);

  // quick-add form
  const [newExpense, setNewExpense] = useState({
    date: isoDateUTC(new Date()),
    category: "Food - Morning",
    description: "",
    amount: ""
  });

  // sync indicator
  const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const updateLastSynced = (when = new Date()) => setLastSyncedAt(when);

  // fixed order array to render fixed expenses in consistent order
  const fixedOrder = ["rent", "mobile", "electricity", "gym"];

  // localforage config (run once)
  useEffect(() => {
    localforage.config({ name: "expense-tracker-kirubhakaran" });
  }, []);

  // load cached categories/settings/expenses on mount or when user changes
  useEffect(() => {
    (async () => {
      try {
        const cachedCats = await localforage.getItem("et_categories");
        if (cachedCats) setCategories(cachedCats);

        const cachedSettings = await localforage.getItem("et_settings");
        if (cachedSettings) {
          if (cachedSettings.fixedExpenses) setFixedExpenses(cachedSettings.fixedExpenses);
          if (typeof cachedSettings.fixedSavings !== "undefined") setFixedSavings(Number(cachedSettings.fixedSavings || 0));
        }

        const cachedExpenses = await localforage.getItem("et_expenses");
        if (cachedExpenses && (!user)) {
          setExpenses(cachedExpenses);
        }
      } catch (err) {
        console.warn("Error loading local cache", err);
      }
    })();
  }, [user]);

  // online/offline detection
  useEffect(() => {
    const handler = () => setIsOnline(navigator.onLine);
    window.addEventListener("online", handler);
    window.addEventListener("offline", handler);
    return () => {
      window.removeEventListener("online", handler);
      window.removeEventListener("offline", handler);
    };
  }, []);

  // cache helpers
  const cacheExpensesLocally = async (arr) => {
    try { await localforage.setItem("et_expenses", arr || []); } catch (e) {}
  };
  const cacheCategoriesLocally = async (cats) => {
    try { await localforage.setItem("et_categories", cats || []); } catch (e) {}
  };
  const cacheSettingsLocally = async (settings) => {
    try { await localforage.setItem("et_settings", settings || {}); } catch (e) {}
  };

  // whenever expenses change, persist locally (so refresh shows them even when not signed-in)
  useEffect(() => {
    cacheExpensesLocally(expenses);
  }, [expenses]);

  // whenever categories / fixedExpenses / fixedSavings change, persist locally
  useEffect(() => {
    cacheCategoriesLocally(categories);
  }, [categories]);

  useEffect(() => {
    cacheSettingsLocally({ fixedExpenses, fixedSavings });
  }, [fixedExpenses, fixedSavings]);

  /* -------------------------
     Firestore sync (when signed-in)
     - subscribe to expenses collection & settings doc
     ------------------------- */
  useEffect(() => {
    if (!user) return;

    // expenses subscription
    const expensesColRef = collection(db, `users/${user.uid}/expenses`);
    const q = query(expensesColRef, orderBy("date", "desc"));
    const unsubExpenses = onSnapshot(q, (qsnap) => {
      console.log("[ExpenseTracker] expenses snapshot received, docs:", qsnap.size);
      const serverExpenses = [];
      qsnap.forEach((d) => {
        const raw = d.data();
        // normalize date field in case stored as Timestamp
        let dateStr = raw.date;
        if (raw.date && typeof raw.date.toDate === "function") {
          dateStr = raw.date.toDate().toISOString().split("T")[0];
        } else if (raw.date && raw.date.seconds) {
          dateStr = new Date(raw.date.seconds * 1000).toISOString().split("T")[0];
        } else if (typeof raw.date === "string") {
          dateStr = isoDateUTC(raw.date);
        }
        serverExpenses.push({
          id: d.id,
          date: dateStr,
          category: raw.category,
          description: raw.description || "",
          amount: Number(raw.amount || 0)
        });
      });
      // set canonical list and cache it locally so device has offline copy
      setExpenses(serverExpenses);
      localforage.setItem("et_expenses", serverExpenses).catch(() => {});
      updateLastSynced();
    }, (err) => {
      console.error("[ExpenseTracker] expenses onSnapshot error", err);
      setSyncError(err.message || String(err));
    });

    // settings subscription
    const settingsDocRef = doc(db, `users/${user.uid}/settings/prefs`);
    const unsubSettings = onSnapshot(settingsDocRef, (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      if (d.categories) {
        setCategories(d.categories);
        cacheCategoriesLocally(d.categories);
      }
      if (d.fixedExpenses) {
        setFixedExpenses(d.fixedExpenses);
      }
      if (typeof d.fixedSavings !== "undefined") {
        setFixedSavings(Number(d.fixedSavings || 0));
      }
      // persist settings locally
      cacheSettingsLocally({
        fixedExpenses: d.fixedExpenses || fixedExpenses,
        fixedSavings: typeof d.fixedSavings !== "undefined" ? Number(d.fixedSavings) : fixedSavings
      });
    }, (err) => {
      console.warn("settings onSnapshot err", err);
      setSyncError(err.message || String(err));
    });

    return () => {
      try { unsubExpenses(); } catch (e) {}
      try { unsubSettings(); } catch (e) {}
    };
  }, [user]);

  /* -------------------------
     Add / remove expense
     ------------------------- */
  const addExpenseToStore = async (expenseObj) => {
    const clean = {
      date: isoDateUTC(expenseObj.date),
      category: expenseObj.category,
      description: expenseObj.description || "",
      amount: Number(expenseObj.amount) || 0
    };
    if (clean.amount <= 0) {
      alert("Enter a valid amount");
      return;
    }

    if (user) {
      try {
        const colRef = collection(db, `users/${user.uid}/expenses`);
        await addDoc(colRef, { ...clean, createdAt: serverTimestamp() });
        updateLastSynced();
      } catch (err) {
        console.warn("addDoc failed, fallback to local", err);
        const e = { ...clean, id: Date.now().toString() };
        setExpenses(prev => {
          const next = [e, ...prev];
          cacheExpensesLocally(next);
          return next;
        });
      }
    } else {
      const e = { ...clean, id: Date.now().toString() };
      setExpenses(prev => {
        const next = [e, ...prev];
        cacheExpensesLocally(next);
        return next;
      });
    }
  };

  const handleAddExpenseFromForm = () => {
    addExpenseToStore(newExpense);
    // reset quick add form to defaults
    setNewExpense({
      date: isoDateUTC(new Date()),
      category: categories[0] || "Other",
      description: "",
      amount: ""
    });
  };

  const removeExpense = async (id) => {
    if (!window.confirm("Delete this expense?")) return;
    if (user) {
      try {
        const docRef = doc(db, `users/${user.uid}/expenses`, id);
        await deleteDoc(docRef);
        updateLastSynced();
      } catch (err) {
        console.warn("deleteDoc failed, fallback local delete", err);
        setExpenses(prev => {
          const next = prev.filter(e => e.id !== id);
          cacheExpensesLocally(next);
          return next;
        });
      }
    } else {
      setExpenses(prev => {
        const next = prev.filter(e => e.id !== id);
        cacheExpensesLocally(next);
        return next;
      });
    }
  };

  /* -------------------------
     Category management
     ------------------------- */
  const addCategory = async (name) => {
    if (!name || name.trim() === "") return;
    if (categories.includes(name)) return alert("Category already exists");

    // update locally first (stable)
    setCategories(prev => {
      const next = [...prev, name];
      cacheCategoriesLocally(next);
      return next;
    });
    setNewCategoryName("");

    if (user) {
      try {
        await setDoc(doc(db, `users/${user.uid}/settings/prefs`), {
          categories: [...categories, name],
          fixedExpenses,
          fixedSavings,
          updatedAt: serverTimestamp()
        }, { merge: true });
        updateLastSynced();
      } catch (err) {
        console.warn("saving categories to server failed", err);
      }
    }
  };

  const renameCategory = async (oldName) => {
    const newName = prompt("Rename category", oldName);
    if (!newName || newName.trim() === "" || categories.includes(newName)) return;

    // update categories + local cache and update any local expense items
    setCategories(prev => {
      const next = prev.map(c => (c === oldName ? newName : c));
      cacheCategoriesLocally(next);
      return next;
    });

    setExpenses(prev => {
      const next = prev.map(e => e.category === oldName ? { ...e, category: newName } : e);
      cacheExpensesLocally(next);
      return next;
    });

    // save to server settings (merge)
    if (user) {
      try {
        await setDoc(doc(db, `users/${user.uid}/settings/prefs`), {
          categories: categories.map(c => (c === oldName ? newName : c)),
          fixedExpenses,
          fixedSavings,
          updatedAt: serverTimestamp()
        }, { merge: true });
        updateLastSynced();
      } catch (err) {
        console.warn("renameCategory save failed", err);
      }

      // Without 'where' and 'writeBatch' imports, fetch all expense docs and update those matching oldName.
      try {
        const expensesRef = collection(db, `users/${user.uid}/expenses`);
        const snap = await getDocs(query(expensesRef, orderBy("date", "desc")));
        const matchingDocs = [];
        snap.forEach((d) => {
          const data = d.data();
          if (data && data.category === oldName) matchingDocs.push(d);
        });

        // Update each matched doc individually with setDoc({ category: newName }, { merge: true })
        for (const d of matchingDocs) {
          try {
            const docRef = doc(db, `users/${user.uid}/expenses`, d.id);
            await setDoc(docRef, { category: newName, migratedAt: serverTimestamp() }, { merge: true });
          } catch (err) {
            console.warn("Failed to update doc", d.id, err);
          }
        }
        updateLastSynced();
      } catch (err) {
        console.warn("Failed to migrate expense docs for renamed category", err);
      }
    }
  };

  const deleteCategory = (name) => {
    if (!window.confirm(`Delete category "${name}"? Existing expenses will keep the text value.`)) return;
    setCategories(prev => {
      const next = prev.filter(c => c !== name);
      cacheCategoriesLocally(next);
      return next;
    });
    if (user) {
      setDoc(doc(db, `users/${user.uid}/settings/prefs`), {
        categories: categories.filter(c => c !== name),
        fixedExpenses,
        fixedSavings,
        updatedAt: serverTimestamp()
      }, { merge: true }).catch(err => console.warn("deleteCategory save failed", err));
    }
  };

  /* -------------------------
     Local -> server deduped migration on sign-in
     ------------------------- */
  const uploadLocalExpensesOnSignIn = useCallback(async (uid) => {
    try {
      const local = (await localforage.getItem("et_expenses")) || [];
      if (!local || local.length === 0) return;

      const colRef = collection(db, `users/${uid}/expenses`);
      const serverSnap = await getDocs(query(colRef, orderBy("date", "desc")));
      const serverList = [];
      serverSnap.forEach(d => {
        const dt = d.data();
        const dateVal = (dt.date && typeof dt.date.toDate === "function")
          ? dt.date.toDate().toISOString().split("T")[0]
          : (typeof dt.date === "string" ? isoDateUTC(dt.date) : dt.date);
        serverList.push({
          date: dateVal,
          category: dt.category,
          amount: Number(dt.amount || 0),
          description: dt.description || ""
        });
      });

      const existsOnServer = (item) => serverList.some(s =>
        s.date === isoDateUTC(item.date) &&
        s.category === item.category &&
        Number(s.amount) === Number(item.amount) &&
        (s.description || "") === (item.description || "")
      );

      const toUpload = local.filter(l => !existsOnServer(l));
      if (toUpload.length === 0) {
        await localforage.setItem("et_expenses", []);
        return;
      }

      for (const e of toUpload) {
        try {
          await addDoc(colRef, {
            date: isoDateUTC(e.date),
            category: e.category,
            description: e.description || "",
            amount: Number(e.amount || 0),
            createdAt: serverTimestamp(),
            source: "local-merged"
          });
        } catch (err) {
          console.warn("uploadLocal item failed", err);
        }
      }

      // clear local after merging to avoid re-upload
      await localforage.setItem("et_expenses", []);
      updateLastSynced();
    } catch (err) {
      console.warn("uploadLocalExpensesOnSignIn failed", err);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    uploadLocalExpensesOnSignIn(user.uid);
  }, [user, uploadLocalExpensesOnSignIn]);

  /* -------------------------
     Auto-save settings (debounced) when fixedExpenses or fixedSavings changes
     ------------------------- */
  const saveSettingsToServer = useCallback(async (uid, settings) => {
    if (!uid) return;
    try {
      await setDoc(doc(db, `users/${uid}/settings/prefs`), {
        fixedExpenses: settings.fixedExpenses,
        fixedSavings: settings.fixedSavings,
        categories,
        updatedAt: serverTimestamp()
      }, { merge: true });
      updateLastSynced();
    } catch (err) {
      console.warn("saveSettingsToServer failed", err);
    }
  }, [categories]);

  const debouncedSaveSettings = useDebouncedCallback((uid, settings) => {
    saveSettingsToServer(uid, settings);
  }, 1000, [saveSettingsToServer]);

  useEffect(() => {
    // always cache locally
    cacheSettingsLocally({ fixedExpenses, fixedSavings });
    if (user) {
      debouncedSaveSettings(user.uid, { fixedExpenses, fixedSavings });
    }
  }, [fixedExpenses, fixedSavings, user, debouncedSaveSettings]);

  /* -------------------------
     Derived data for UI & charts
     ------------------------- */
  const getMonthExpenses = useCallback(() => {
    const month = selectedDate.getMonth();
    const year = selectedDate.getFullYear();
    return expenses.filter(exp => {
      const d = new Date(exp.date + "T00:00:00Z");
      return d.getMonth() === month && d.getFullYear() === year;
    });
  }, [expenses, selectedDate]);

  const getDayExpenses = useCallback(() => {
    const ds = isoDateUTC(selectedDate);
    return expenses.filter(exp => exp.date === ds);
  }, [expenses, selectedDate]);

  const currentExpenses = viewMode === "month" ? getMonthExpenses() : getDayExpenses();
  const totalIncome = Number(salary || 0) + Number(additionalIncome || 0);
  const totalVariableExpenses = currentExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  const totalFixedExpenses = Object.values(fixedExpenses).reduce((s, v) => s + (Number(v) || 0), 0);

  // totalExpenses includes monthly fixed expenses + variable + fixedSavings
  const totalExpenses = viewMode === "month" ? totalFixedExpenses + totalVariableExpenses + Number(fixedSavings || 0) : totalVariableExpenses;
  const savings = totalIncome - totalExpenses;

  // category breakdown (only categories that have values)
  const categoryExpenses = categories.reduce((acc, cat) => {
    const total = currentExpenses.filter(e => e.category === cat).reduce((s, e) => s + (Number(e.amount) || 0), 0);
    if (total > 0) acc.push({ name: cat.replace("Food - ", ""), value: total });
    return acc;
  }, []);

  // pie data: include fixed items with stable order
  const pieChartData = viewMode === "month" ? [
    ...categoryExpenses,
    { name: "Rent", value: fixedExpenses.rent || 0 },
    { name: "Mobile", value: fixedExpenses.mobile || 0 },
    { name: "EB Bill", value: fixedExpenses.electricity || 0 },
    { name: "Gym", value: fixedExpenses.gym || 0 }
  ] : categoryExpenses;

  // daily trend 0..n with baseline 0
  const getDailyTrend = () => {
    const monthExpenses = getMonthExpenses();
    const daily = {};
    monthExpenses.forEach(e => {
      const day = new Date(e.date + "T00:00:00Z").getDate();
      daily[day] = (daily[day] || 0) + (Number(e.amount) || 0);
    });
    const daysInMonth = new Date(selectedDate.getFullYear(), selectedDate.getMonth() + 1, 0).getDate();
    return Array.from({ length: daysInMonth }, (_, i) => ({ day: i + 1, amount: daily[i + 1] || 0 }));
  };

  // CSV / export — add BOM to help Excel detect UTF-8 and rupee symbol
  const downloadExcel = () => {
    let csv = `Expense Report - ${selectedDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}\n\n\uFEFF`;
    csv += 'INCOME SUMMARY\n';
    csv += `Fixed Salary,₹${salary}\n`;
    csv += `Additional Income,₹${additionalIncome}\n`;
    csv += `Total Income,₹${totalIncome}\n\n`;

    if (viewMode === 'month') {
      csv += 'FIXED EXPENSES\n';
      fixedOrder.forEach(k => {
        const label = k === 'electricity' ? 'EB Bill' : k;
        csv += `${label},₹${fixedExpenses[k] || 0}\n`;
      });
      csv += `Fixed Savings,₹${fixedSavings}\n\n`;
    }

    csv += 'VARIABLE EXPENSES\n';
    csv += 'Date,Category,Description,Amount\n';
    currentExpenses.forEach(exp => {
      const desc = (exp.description || "").replace(/"/g, '""');
      csv += `${exp.date},${exp.category},"${desc}",${exp.amount}\n`;
    });

    csv += `\nTotal Variable Expenses,,${totalVariableExpenses}\n`;
    if (viewMode === 'month') {
      csv += `Total Fixed Expenses,,${totalFixedExpenses}\n`;
      csv += `Total Expenses (including fixed savings),,${(totalFixedExpenses + totalVariableExpenses + Number(fixedSavings || 0))}\n`;
      csv += `Savings,,${savings}\n`;
    }

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `expense_report_${isoDateUTC(selectedDate)}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  /* -------------------------
     UI small components
     ------------------------- */
  const SyncIndicator = () => (
    <div className="flex items-center gap-2 text-sm text-gray-600">
      {isOnline ? <Cloud size={16} /> : <CloudOff size={16} />}
      <div>
        <div>{isOnline ? "Online" : "Offline"}</div>
        <div style={{ fontSize: 11, color: "#6b7280" }}>
          {lastSyncedAt ? `Last synced: ${new Date(lastSyncedAt).toLocaleString()}` : "Not synced yet"}
        </div>
      </div>
    </div>
  );

  // share handler (navigator.share or fallback to clipboard)
  const handleShare = async () => {
    const url = window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Expense Tracker", url });
      } else if (navigator.clipboard) {
        await navigator.clipboard.writeText(url);
        alert("App URL copied to clipboard: " + url);
      } else {
        const el = document.createElement("textarea");
        el.value = url;
        document.body.appendChild(el);
        el.select();
        document.execCommand("copy");
        document.body.removeChild(el);
        alert("App URL copied to clipboard.");
      }
    } catch (err) {
      console.warn("Share failed", err);
      alert("Unable to share automatically — copy this link: " + url);
    }
  };

  /* -------------------------
     Render
     ------------------------- */
  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-50 via-purple-50 to-pink-50">
      {/* header */}
      <div className="bg-white shadow-lg sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <Wallet className="text-indigo-600" size={32} />
            <div>
              <h1 className="text-xl font-bold text-gray-800">Expense Tracker</h1>
              <p className="text-xs text-gray-500">Smart Money Management</p>
            </div>
          </div>
          <SyncIndicator />
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-6">
        {syncError && <div className="p-3 bg-red-50 text-red-800 rounded mb-4">Sync error: {syncError}</div>}

        {/* Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div className="bg-gradient-to-br from-emerald-500 to-emerald-600 rounded-2xl p-5 text-white shadow-lg">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase tracking-wide opacity-90">Income</span>
              <TrendingUp size={20} />
            </div>
            <div className="text-3xl font-bold mb-3">₹{totalIncome.toLocaleString()}</div>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between items-center">
                <span>Salary:</span>
                <input type="number" value={salary} onChange={(e) => setSalary(Number(e.target.value || 0))}
                       className="w-24 px-2 py-1 rounded bg-white/20 text-white text-right backdrop-blur" />
              </div>
              <div className="flex justify-between items-center">
                <span>Extra:</span>
                <input type="number" value={additionalIncome} onChange={(e) => setAdditionalIncome(Number(e.target.value || 0))}
                       className="w-24 px-2 py-1 rounded bg-white/20 text-white text-right backdrop-blur" />
              </div>
            </div>
          </div>

          <div className="bg-gradient-to-br from-rose-500 to-rose-600 rounded-2xl p-5 text-white shadow-lg">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase tracking-wide opacity-90">Expenses</span>
              <TrendingDown size={20} />
            </div>
            <div className="text-3xl font-bold mb-3">₹{(totalFixedExpenses + totalVariableExpenses).toLocaleString()}</div>
            <div className="space-y-1 text-sm">
              <div className="flex justify-between">
                <span>Variable:</span>
                <span>₹{totalVariableExpenses.toLocaleString()}</span>
              </div>
              {viewMode === 'month' && (
                <div className="flex justify-between">
                  <span>Fixed:</span>
                  <span>₹{totalFixedExpenses.toLocaleString()}</span>
                </div>
              )}
            </div>
          </div>

          <div className={`bg-gradient-to-br ${savings >= 0 ? 'from-blue-500 to-blue-600' : 'from-amber-500 to-amber-600'} rounded-2xl p-5 text-white shadow-lg`}>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-bold uppercase tracking-wide opacity-90">Savings</span>
              <DollarSign size={20} />
            </div>
            <div className="text-3xl font-bold mb-3">₹{(savings).toLocaleString()}</div>
            {viewMode === 'month' && (
              <div className="text-sm">
                <div className="flex justify-between">
                  <span>Fixed Saving:</span>
                  <span>₹{Number(fixedSavings || 0).toLocaleString()}</span>
                </div>
                <div className="flex justify-between">
                  <span>Rate:</span>
                  <span>{totalIncome > 0 ? ((savings / totalIncome) * 100).toFixed(1) : 0}%</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Date selector */}
        <div className="bg-white rounded-2xl p-5 shadow-lg mb-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex gap-2">
              <button onClick={() => setViewMode('month')} className={`px-4 py-2 rounded-lg font-semibold transition ${viewMode === 'month' ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700'}`}>Month View</button>
              <button onClick={() => setViewMode('day')} className={`px-4 py-2 rounded-lg font-semibold transition ${viewMode === 'day' ? 'bg-indigo-600 text-white' : 'bg-gray-100 text-gray-700'}`}>Day View</button>
            </div>
            <div />
          </div>

          <div className="flex items-center justify-between">
            <button onClick={() => viewMode === 'month' ? setSelectedDate(new Date(selectedDate.getFullYear(), selectedDate.getMonth()-1, 1)) : setSelectedDate(d => new Date(d.getFullYear(), d.getMonth(), d.getDate()-1))} className="p-2 rounded-lg bg-gray-100 hover:bg-gray-200 transition"><ChevronLeft size={24} /></button>

            <div className="text-center">
              <div className="text-2xl font-bold text-gray-800">
                {viewMode === 'month' ? selectedDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : selectedDate.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' })}
              </div>
              <div className="text-sm text-gray-500 mt-1">{currentExpenses.length} transaction{currentExpenses.length !== 1 ? 's' : ''}</div>
            </div>

            <button onClick={() => viewMode === 'month' ? setSelectedDate(new Date(selectedDate.getFullYear(), selectedDate.getMonth()+1, 1)) : setSelectedDate(d => new Date(d.getFullYear(), d.getMonth(), d.getDate()+1))} className="p-2 rounded-lg bg-gray-100 hover:bg-gray-200 transition"><ChevronRight size={24} /></button>
          </div>
        </div>

        {/* Quick add */}
        <div className="bg-gradient-to-br from-indigo-500 to-purple-600 rounded-2xl p-5 shadow-lg mb-6">
          <h3 className="text-white font-bold text-lg mb-4 flex items-center gap-2"><Plus size={20} /> Quick Add Expense</h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input type="date" value={newExpense.date} onChange={(e) => setNewExpense({...newExpense, date: isoDateUTC(e.target.value)})} className="px-4 py-3 rounded-lg text-black border-2 border-gray-200" />
            <select value={newExpense.category} onChange={(e) => setNewExpense({...newExpense, category: e.target.value})} className="px-4 py-3 rounded-lg text-black border-2 border-gray-200">
              {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
            </select>

            <input type="text" value={newExpense.description} onChange={(e) => setNewExpense({...newExpense, description: e.target.value})} placeholder="Description (e.g., Coffee)" className="px-4 py-3 rounded-lg text-black placeholder-gray-500 border-2 border-gray-200" />
            <input type="number" value={newExpense.amount} onChange={(e) => setNewExpense({...newExpense, amount: e.target.value})} placeholder="Amount ₹" className="px-4 py-3 rounded-lg text-black placeholder-gray-500 border-2 border-gray-200" />
          </div>

          <div className="mt-3 flex gap-3">
            <button onClick={handleAddExpenseFromForm} className="flex-1 bg-white text-indigo-600 font-bold py-3 px-6 rounded-lg hover:bg-gray-100 transition shadow-lg">Add Expense</button>
            <button onClick={downloadExcel} className="px-6 bg-green-600 text-white font-bold py-3 rounded-lg hover:bg-green-700 transition flex items-center gap-2"><Download size={18} /> CSV</button>
          </div>
        </div>

        {/* Day view -> calendar + list */}
        {viewMode === 'day' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
            <div className="bg-white rounded-2xl p-4 shadow-lg">
              <DayPicker mode="single" selected={selectedDate} onSelect={(d) => d && setSelectedDate(d)} />
            </div>

            <div className="lg:col-span-2 bg-white rounded-2xl p-5 shadow-lg">
              <h3 className="font-bold text-xl text-gray-800 mb-4">Transactions on {selectedDate.toLocaleDateString()}</h3>
              <div className="space-y-2 max-h-96 overflow-y-auto">
                {getDayExpenses().length === 0 ? (
                  <div className="text-center py-12 text-gray-400">
                    <Calendar size={48} className="mx-auto mb-3 opacity-50" />
                    <p>No expenses for this day</p>
                  </div>
                ) : (
                  getDayExpenses().slice().reverse().map((exp) => (
                    <div key={exp.id} className="flex items-center justify-between p-4 bg-gray-50 rounded-xl hover:bg-gray-100 transition">
                      <div className="flex-1">
                        <div className="font-semibold text-gray-800">{exp.category}</div>
                        <div className="text-sm text-gray-500">{exp.description || 'No description'}</div>
                        <div className="text-xs text-gray-400 mt-1">{exp.date}</div>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-lg font-bold text-gray-900">₹{Number(exp.amount).toLocaleString()}</div>
                        <button onClick={() => removeExpense(exp.id)} className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition"><Trash2 size={18} /></button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* Month view -> recent transactions */}
        {viewMode === 'month' && (
          <div className="bg-white rounded-2xl p-5 shadow-lg mb-6">
            <h3 className="font-bold text-xl text-gray-800 mb-4">Recent Transactions</h3>
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {currentExpenses.length === 0 ? (
                <div className="text-center py-12 text-gray-400">
                  <Calendar size={48} className="mx-auto mb-3 opacity-50" />
                  <p>No expenses for this month</p>
                </div>
              ) : (
                currentExpenses.slice().reverse().map((exp) => (
                  <div key={exp.id} className="flex items-center justify-between p-4 bg-gray-50 rounded-xl hover:bg-gray-100 transition">
                    <div className="flex-1">
                      <div className="font-semibold text-gray-800">{exp.category}</div>
                      <div className="text-sm text-gray-500">{exp.description || 'No description'}</div>
                      <div className="text-xs text-gray-400 mt-1">{exp.date}</div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-lg font-bold text-gray-900">₹{Number(exp.amount).toLocaleString()}</div>
                      <button onClick={() => removeExpense(exp.id)} className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition"><Trash2 size={18} /></button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* Analytics */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
          <div className="bg-white rounded-2xl p-5 shadow-lg">
            <h3 className="font-bold text-xl text-gray-800 mb-4">Expense Distribution</h3>
            {pieChartData.length > 0 ? (
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie data={pieChartData} cx="50%" cy="50%" labelLine={false}
                       label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(0)}%`} outerRadius={100} dataKey="value">
                    {pieChartData.map((entry, idx) => (
                      <Cell key={idx} fill={['#FF6B6B','#4ECDC4','#45B7D1','#FFA07A','#98D8C8','#F7DC6F','#BB8FCE','#85C1E2'][idx % 8]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => `₹${Number(value).toLocaleString()}`} />
                </PieChart>
              </ResponsiveContainer>
            ) : <div className="text-center py-12 text-gray-400">No data to display</div>}
          </div>

          <div className="bg-white rounded-2xl p-5 shadow-lg">
            <h3 className="font-bold text-xl text-gray-800 mb-4">Daily Spending Trend</h3>
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={getDailyTrend()}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="day" />
                <YAxis domain={[0, 'dataMax']} />
                <Tooltip formatter={(v) => `₹${Number(v).toLocaleString()}`} />
                <Legend />
                <Line type="monotone" dataKey="amount" stroke="#8884d8" strokeWidth={2} name="Daily Expense" isAnimationActive={false}/>
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Settings */}
        <div className="bg-white rounded-2xl p-5 shadow-lg mb-6">
          <h3 className="font-bold text-xl text-gray-800 mb-4">Fixed Monthly Expenses</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {fixedOrder.map((k) => (
              <div key={k} className="space-y-2">
                <label className="block text-sm font-semibold text-gray-700 capitalize">{k === 'electricity' ? 'EB Bill' : k}</label>
                <input type="number" value={fixedExpenses[k] || 0} onChange={(e) => setFixedExpenses(prev => {
                  const next = ({ ...prev, [k]: Number(e.target.value || 0) });
                  cacheSettingsLocally({ fixedExpenses: next, fixedSavings });
                  return next;
                })} className="w-full px-4 py-3 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none transition" />
              </div>
            ))}
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-gray-700">Fixed Monthly Saving</label>
              <input type="number" value={fixedSavings} onChange={(e) => setFixedSavings(Number(e.target.value || 0))} className="w-full px-4 py-3 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none transition" />
              <div className="text-xs text-gray-500">Amount you set aside every month (reduces available money).</div>
            </div>
          </div>

          <div className="mt-6">
            <h4 className="font-bold text-lg mb-3">Categories</h4>
            <div className="space-y-2">
              {categories.map(cat => (
                <div key={cat} className="flex items-center justify-between p-3 bg-gray-50 rounded-lg">
                  <div className="font-medium">{cat}</div>
                  <div className="flex gap-2">
                    <button onClick={() => renameCategory(cat)} className="px-3 py-1 text-sm bg-indigo-100 text-indigo-700 rounded hover:bg-indigo-200 transition">Edit</button>
                    <button onClick={() => deleteCategory(cat)} className="px-3 py-1 text-sm bg-red-100 text-red-700 rounded hover:bg-red-200 transition">Delete</button>
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex gap-2">
              <input value={newCategoryName} onChange={(e) => setNewCategoryName(e.target.value)} placeholder="New category name" className="flex-1 px-4 py-2 border-2 border-gray-200 rounded-lg focus:border-indigo-500 focus:outline-none" />
              <button onClick={() => addCategory(newCategoryName.trim())} className="px-6 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition font-semibold">Add</button>
            </div>
          </div>

          <div className="mt-6 flex gap-3">
            <button onClick={downloadExcel} className="px-6 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 transition font-semibold flex items-center gap-2"><Download size={18} /> Export CSV</button>
            <button onClick={handleShare} className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-semibold flex items-center gap-2"><Share2 size={18} /> Share</button>
          </div>
        </div>
      </div>
    </div>
  );
}
