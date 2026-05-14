import { useEffect, useMemo, useState } from "react";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  updateDoc,
} from "firebase/firestore";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock3,
  LogOut,
  MapPin,
  Radio,
  Shield,
} from "lucide-react";

import { auth, db } from "./firebase";

const STATUSES = ["Pending", "Dispatched", "Resolved"];

function normalizeCoords(incident) {
  const location = incident.location ?? incident.coordinates ?? incident.geoPoint;
  const linkCoords = parseCoordsFromLocationLink(incident.locationLink);
  const lat =
    incident.latitude ??
    incident.lat ??
    incident._latitude ??
    location?.latitude ??
    location?.lat ??
    location?._latitude ??
    linkCoords?.lat;

  const lng =
    incident.longitude ??
    incident.lng ??
    incident.long ??
    incident.lon ??
    incident._longitude ??
    location?.longitude ??
    location?.lng ??
    location?.long ??
    location?.lon ??
    location?._longitude ??
    linkCoords?.lng;

  if (lat == null || lng == null) return null;

  const parsedLat = Number(lat);
  const parsedLng = Number(lng);

  if (Number.isNaN(parsedLat) || Number.isNaN(parsedLng)) return null;

  return {
    lat: parsedLat,
    lng: parsedLng,
  };
}

function parseCoordsFromLocationLink(locationLink) {
  if (!locationLink || typeof locationLink !== "string") return null;

  try {
    const url = new URL(locationLink);
    const query = url.searchParams.get("query") || url.searchParams.get("q");
    if (query) {
      const coords = parseCoordsFromText(query);
      if (coords) return coords;
    }
  } catch {
    return parseCoordsFromText(locationLink);
  }

  return parseCoordsFromText(locationLink);
}

function parseCoordsFromText(text) {
  const match = String(text).match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (!match) return null;

  const lat = Number(match[1]);
  const lng = Number(match[2]);

  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;
  return { lat, lng };
}

function getEvidence(incident) {
  return (
    incident.evidenceBase64 ||
    incident.imageBase64 ||
    incident.photoBase64 ||
    incident.evidenceImage ||
    incident.evidence ||
    incident.photo ||
    incident.imageUrl ||
    incident.image ||
    null
  );
}

function evidenceToSrc(value) {
  if (!value) return "";
  const imageValue = String(value).trim();
  if (imageValue.startsWith("data:image")) return imageValue;
  if (imageValue.startsWith("http://") || imageValue.startsWith("https://")) {
    return imageValue;
  }
  return `data:image/jpeg;base64,${imageValue}`;
}

function formatConfidence(value) {
  if (value == null || value === "") return "N/A";
  if (typeof value === "number") {
    return value <= 1 ? `${Math.round(value * 100)}%` : `${Math.round(value)}%`;
  }
  return String(value);
}

function getIncidentDate(incident) {
  const value =
    incident.createdAt ??
    incident.timestamp ??
    incident.reportedAt ??
    incident.reported_at ??
    incident.date ??
    incident.time;

  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (value instanceof Date) return value;

  if (typeof value === "number") {
    const millis = value < 10000000000 ? value * 1000 : value;
    const date = new Date(millis);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  if (typeof value === "string") {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }

  if (typeof value === "object" && typeof value.seconds === "number") {
    return new Date(value.seconds * 1000);
  }

  return null;
}

function formatTime(incident) {
  const date = getIncidentDate(incident);
  if (!date) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function getOsmMapUrl(coords) {
  const delta = 0.01;
  const left = coords.lng - delta;
  const right = coords.lng + delta;
  const top = coords.lat + delta;
  const bottom = coords.lat - delta;

  return `https://www.openstreetmap.org/export/embed.html?bbox=${left}%2C${bottom}%2C${right}%2C${top}&layer=mapnik&marker=${coords.lat}%2C${coords.lng}`;
}

function getGoogleMapsLink(incident, coords) {
  if (incident?.locationLink) return incident.locationLink;
  if (!coords) return "";
  return `https://www.google.com/maps?q=${coords.lat},${coords.lng}`;
}

function getAuthErrorMessage(error) {
  const messages = {
    "auth/invalid-api-key": "Firebase API key is invalid. Check your .env file.",
    "auth/invalid-credential": "Invalid email or password.",
    "auth/invalid-email": "Enter a valid email address.",
    "auth/missing-password": "Enter the password for this account.",
    "auth/network-request-failed": "Network error. Check your connection and try again.",
    "auth/operation-not-allowed":
      "Email/password sign-in is disabled in Firebase Authentication.",
    "auth/user-disabled": "This Firebase user account has been disabled.",
    "auth/user-not-found": "No Firebase user exists with this email address.",
    "auth/wrong-password": "The password is incorrect for this account.",
  };

  return messages[error.code] || `Login failed: ${error.code || error.message}`;
}

function getAdminCheckErrorMessage(error) {
  const messages = {
    "permission-denied":
      "Firestore denied access. Update your rules to allow signed-in admins to read policeadmins and incidents.",
    unauthenticated: "Firebase says this session is not authenticated. Sign in again.",
    unavailable: "Firestore is temporarily unavailable. Check your connection and try again.",
    "not-found":
      "Firestore database was not found. Make sure Firestore Database is created in Firebase.",
  };

  return messages[error.code] || `Could not verify police admin permissions: ${error.code || error.message}`;
}

export default function Dashboard() {
  const [user, setUser] = useState(null);
  const [authorized, setAuthorized] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loadingLogin, setLoadingLogin] = useState(false);
  const [error, setError] = useState("");

  const [incidents, setIncidents] = useState([]);
  const [selectedIncident, setSelectedIncident] = useState(null);
  const [selectedEvidence, setSelectedEvidence] = useState(undefined);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setCheckingAuth(true);
      setError("");

      if (!currentUser) {
        setUser(null);
        setAuthorized(false);
        setCheckingAuth(false);
        return;
      }

      try {
        const adminSnap = await getDoc(doc(db, "policeadmins", currentUser.uid));

        if (!adminSnap.exists() || adminSnap.data().active === false) {
          await signOut(auth);
          setUser(null);
          setAuthorized(false);
          setError("Access denied. This account is not registered as a police admin.");
          return;
        }

        setUser(currentUser);
        setAuthorized(true);
      } catch (authError) {
        console.error(authError);
        setUser(null);
        setAuthorized(false);
        setError(getAdminCheckErrorMessage(authError));
      } finally {
        setCheckingAuth(false);
      }
    });

    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!authorized) return undefined;

    const unsubscribe = onSnapshot(
      collection(db, "incidents"),
      (snapshot) => {
        const liveIncidents = snapshot.docs
          .map((incidentDoc) => ({
            id: incidentDoc.id,
            ...incidentDoc.data(),
          }))
          .sort((first, second) => {
            const firstTime = getIncidentDate(first)?.getTime() ?? 0;
            const secondTime = getIncidentDate(second)?.getTime() ?? 0;
            return secondTime - firstTime;
          });

        setIncidents(liveIncidents);
      },
      (snapshotError) => {
        console.error(snapshotError);
        setError("Could not load real-time incident reports.");
      }
    );

    return unsubscribe;
  }, [authorized]);

  const selectedForMap = useMemo(() => {
    return selectedIncident ?? incidents[0] ?? null;
  }, [incidents, selectedIncident]);

  const selectedCoords = selectedForMap ? normalizeCoords(selectedForMap) : null;
  const pendingCount = incidents.filter(
    (incident) => (incident.status || "Pending") === "Pending"
  ).length;
  const dispatchedCount = incidents.filter(
    (incident) => incident.status === "Dispatched"
  ).length;
  const resolvedCount = incidents.filter(
    (incident) => incident.status === "Resolved"
  ).length;

  async function handleLogin(event) {
    event.preventDefault();
    setLoadingLogin(true);
    setError("");

    try {
      await signInWithEmailAndPassword(auth, email.trim(), password);
    } catch (loginError) {
      console.error(loginError);
      setError(getAuthErrorMessage(loginError));
    } finally {
      setLoadingLogin(false);
    }
  }

  async function handleStatusChange(incidentId, status) {
    try {
      await updateDoc(doc(db, "incidents", incidentId), {
        status,
        updatedAt: serverTimestamp(),
      });
    } catch (statusError) {
      console.error(statusError);
      setError("Failed to update incident status.");
    }
  }

  if (checkingAuth) {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-950 text-slate-100">
        <div className="flex items-center gap-3 rounded-lg border border-slate-800 bg-slate-900 px-5 py-4 text-slate-300">
          <Radio className="h-5 w-5 animate-pulse text-cyan-400" />
          Verifying command access...
        </div>
      </main>
    );
  }

  if (!authorized) {
    return (
      <main className="grid min-h-screen place-items-center bg-slate-950 px-4 text-slate-100">
        <form
          onSubmit={handleLogin}
          className="w-full max-w-md rounded-lg border border-slate-800 bg-slate-900 p-6 shadow-2xl"
        >
          <div className="mb-6 flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-md bg-cyan-500/10 text-cyan-400">
              <Shield className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">UGsafe Command Center</h1>
              <p className="text-sm text-slate-400">Authorized police admins only</p>
            </div>
          </div>

          {error && (
            <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              {error}
            </div>
          )}

          <label className="mb-2 block text-sm text-slate-300" htmlFor="email">
            Email
          </label>
          <input
            id="email"
            className="mb-4 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none transition focus:border-cyan-400"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />

          <label className="mb-2 block text-sm text-slate-300" htmlFor="password">
            Password
          </label>
          <input
            id="password"
            className="mb-5 w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 outline-none transition focus:border-cyan-400"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />

          <button
            type="submit"
            disabled={loadingLogin}
            className="w-full rounded-md bg-cyan-400 px-4 py-2 font-semibold text-slate-950 transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loadingLogin ? "Signing in..." : "Enter Dashboard"}
          </button>
        </form>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90 px-4 py-4 shadow-lg sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-md bg-cyan-500/10 text-cyan-400">
              <Shield className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">UGsafe Command Center</h1>
              <p className="text-sm text-slate-400">
                Live emergency monitoring for police response teams
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-slate-400 sm:inline">
              {user?.email}
            </span>
            <button
              onClick={() => signOut(auth)}
              className="inline-flex items-center gap-2 rounded-md border border-slate-700 px-3 py-2 text-sm text-slate-300 transition hover:border-red-400 hover:text-red-300"
            >
              <LogOut className="h-4 w-4" />
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-7xl gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[1.2fr_0.8fr]">
        <section>
          <div className="mb-5 grid gap-3 sm:grid-cols-3">
            <Metric label="Pending" value={pendingCount} tone="text-amber-300" />
            <Metric label="Dispatched" value={dispatchedCount} tone="text-cyan-300" />
            <Metric label="Resolved" value={resolvedCount} tone="text-emerald-300" />
          </div>

          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-lg font-semibold">Emergency Reports</h2>
            <span className="rounded-md bg-cyan-500/10 px-3 py-1 text-sm text-cyan-300">
              {incidents.length} live reports
            </span>
          </div>

          {error && (
            <div className="mb-4 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200">
              {error}
            </div>
          )}

          <div className="space-y-4">
            {incidents.map((incident) => {
              const coords = normalizeCoords(incident);
              const incidentType =
                incident.incidentType || incident.type || incident.category || "Unknown";
              const confidence =
                incident.confidenceScore ?? incident.confidence ?? incident.score;
              const evidence = getEvidence(incident);
              const mapsLink = getGoogleMapsLink(incident, coords);

              return (
                <article
                  key={incident.id}
                  onClick={() => setSelectedIncident(incident)}
                  className="rounded-lg border border-slate-800 bg-slate-900 p-4 shadow-lg transition hover:border-cyan-500/50"
                >
                  <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="mb-2 flex items-center gap-2">
                        <AlertTriangle className="h-5 w-5 text-amber-400" />
                        <h3 className="font-semibold">{incidentType}</h3>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-400">
                        <span>
                          Confidence:{" "}
                          <strong className="font-medium text-slate-100">
                            {formatConfidence(confidence)}
                          </strong>
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <Clock3 className="h-4 w-4" />
                          {formatTime(incident)}
                        </span>
                      </div>
                    </div>

                    <StatusBadge status={incident.status || "Pending"} />
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {mapsLink && (
                      <a
                        href={mapsLink}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-2 rounded-md border border-slate-700 px-3 py-2 text-sm text-cyan-300 transition hover:border-cyan-400"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <MapPin className="h-4 w-4" />
                        Google Maps
                      </a>
                    )}

                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedEvidence(evidence);
                      }}
                      className="inline-flex items-center gap-2 rounded-md border border-slate-700 px-3 py-2 text-sm text-slate-200 transition hover:border-cyan-400"
                    >
                      <Camera className="h-4 w-4" />
                      View Evidence
                    </button>

                    <select
                      value={incident.status || "Pending"}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) =>
                        handleStatusChange(incident.id, event.target.value)
                      }
                      className="rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 outline-none transition focus:border-cyan-400"
                    >
                      {STATUSES.map((status) => (
                        <option key={status} value={status}>
                          {status}
                        </option>
                      ))}
                    </select>
                  </div>
                </article>
              );
            })}

            {incidents.length === 0 && (
              <div className="rounded-lg border border-slate-800 bg-slate-900 p-8 text-center text-slate-400">
                No emergency reports received yet.
              </div>
            )}
          </div>
        </section>

        <aside className="h-max rounded-lg border border-slate-800 bg-slate-900 p-4">
          <div className="mb-4 flex items-center gap-2">
            <MapPin className="h-5 w-5 text-cyan-400" />
            <h2 className="text-lg font-semibold">Map View</h2>
          </div>

          {selectedCoords ? (
            <>
              <iframe
                title="Selected incident map"
                className="h-[420px] w-full rounded-md border border-slate-800 bg-slate-950"
                loading="lazy"
                src={getOsmMapUrl(selectedCoords)}
              />
              <a
                href={getGoogleMapsLink(selectedForMap, selectedCoords)}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-2 rounded-md border border-slate-700 px-3 py-2 text-sm text-cyan-300 transition hover:border-cyan-400"
              >
                <MapPin className="h-4 w-4" />
                Open in Google Maps
              </a>
            </>
          ) : (
            <div className="grid h-[420px] place-items-center rounded-md border border-dashed border-slate-700 px-6 text-center text-slate-500">
              Select an incident with coordinates to preview its location.
            </div>
          )}

          {selectedForMap && (
            <div className="mt-4 rounded-md bg-slate-950 p-3 text-sm text-slate-300">
              <div className="mb-1 flex items-center gap-2 text-cyan-300">
                <CheckCircle2 className="h-4 w-4" />
                Selected Incident
              </div>
              <p>{selectedForMap.incidentType || selectedForMap.type || "Unknown"}</p>
              {selectedCoords && (
                <p className="mt-1 text-slate-500">
                  {selectedCoords.lat}, {selectedCoords.lng}
                </p>
              )}
            </div>
          )}
        </aside>
      </main>

      {selectedEvidence !== undefined && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 px-4"
          onClick={() => setSelectedEvidence(undefined)}
        >
          <div
            className="w-full max-w-3xl rounded-lg border border-slate-700 bg-slate-900 p-4 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-lg font-semibold">Evidence Image</h2>
              <button
                type="button"
                onClick={() => setSelectedEvidence(undefined)}
                className="rounded-md border border-slate-700 px-3 py-1 text-sm transition hover:border-red-400 hover:text-red-300"
              >
                Close
              </button>
            </div>

            {selectedEvidence ? (
              <div>
                <img
                  src={evidenceToSrc(selectedEvidence)}
                  alt="Incident evidence"
                  className="max-h-[70vh] w-full rounded-md bg-slate-950 object-contain"
                />
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-slate-700 p-10 text-center text-slate-400">
                No evidence image is attached to this report.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function Metric({ label, value, tone }) {
  return (
    <div className="rounded-lg border border-slate-800 bg-slate-900 p-4">
      <p className="text-sm text-slate-400">{label}</p>
      <p className={`mt-1 text-3xl font-semibold ${tone}`}>{value}</p>
    </div>
  );
}

function StatusBadge({ status }) {
  const classes = {
    Pending: "border-amber-400/30 bg-amber-400/10 text-amber-200",
    Dispatched: "border-cyan-400/30 bg-cyan-400/10 text-cyan-200",
    Resolved: "border-emerald-400/30 bg-emerald-400/10 text-emerald-200",
  };

  return (
    <span
      className={`w-max rounded-md border px-2 py-1 text-xs ${
        classes[status] || "border-slate-700 bg-slate-950 text-slate-300"
      }`}
    >
      {status}
    </span>
  );
}
