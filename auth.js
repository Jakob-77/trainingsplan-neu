// Login ueber ein signiertes, faelschungssicheres Cookie statt einer Sitzungstabelle.
// Passt besser zu "serverless": es gibt keinen dauerhaft laufenden Prozess, der sich
// Sitzungen merken koennte - das Cookie selbst traegt die (signiert und pruefbare) Information.

const jwt = require("jsonwebtoken");
const cookie = require("cookie");
const crypto = require("crypto");

// Schluessel fuer die Login-Cookies. Am besten SESSION_SECRET in Vercel setzen. Fehlt er, wird ein geheimer Wert aus dem
// Datenbank-Zugang abgeleitet - NIE ein fester Text aus dem Code, sonst koennte sich jeder als Trainer ausgeben.
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  (process.env.TURSO_AUTH_TOKEN
    ? crypto.createHash("sha256").update(`trainingsplaner-login:${process.env.TURSO_AUTH_TOKEN}`).digest("hex")
    : crypto.randomBytes(32).toString("hex"));
if (!process.env.SESSION_SECRET) console.warn("SESSION_SECRET ist nicht gesetzt - es wird ein abgeleiteter Schluessel verwendet.");
const COOKIE_NAME = "auth";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 180; // 180 Tage - Login bleibt lange bestehen
const IS_PROD = process.env.NODE_ENV === "production";

function createToken(playerId, version) {
  return jwt.sign({ playerId, v: version || 0 }, SESSION_SECRET, { expiresIn: MAX_AGE_SECONDS });
}

function verifyToken(token) {
  try {
    return jwt.verify(token, SESSION_SECRET, { algorithms: ["HS256"] });
  } catch (e) {
    return null;
  }
}

function setAuthCookie(res, playerId, version) {
  const token = createToken(playerId, version);
  res.setHeader(
    "Set-Cookie",
    cookie.serialize(COOKIE_NAME, token, {
      httpOnly: true,
      secure: IS_PROD, // auf Vercel automatisch https -> true; lokal (http) -> false
      sameSite: "lax",
      path: "/",
      maxAge: MAX_AGE_SECONDS,
    })
  );
}

function clearAuthCookie(res) {
  res.setHeader(
    "Set-Cookie",
    cookie.serialize(COOKIE_NAME, "", {
      httpOnly: true,
      secure: IS_PROD,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    })
  );
}

// Liefert { playerId, version } aus dem Cookie oder null
function getSession(req) {
  const cookies = cookie.parse(req.headers.cookie || "");
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  const payload = verifyToken(token);
  return payload ? { playerId: payload.playerId, version: payload.v || 0, issuedAt: payload.iat || 0 } : null;
}

module.exports = { setAuthCookie, clearAuthCookie, getSession };
