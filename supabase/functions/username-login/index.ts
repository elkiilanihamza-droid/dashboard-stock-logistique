import { createClient } from "npm:@supabase/supabase-js@2";

const appSiteUrl = Deno.env.get("APP_SITE_URL") ??
  "https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/";
const allowedOrigins = new Set([
  new URL(appSiteUrl).origin,
  "https://elkiilanihamza-droid.github.io",
]);

function headers(request: Request) {
  const origin = request.headers.get("Origin") ?? "";
  return {
    "Access-Control-Allow-Origin": allowedOrigins.has(origin)
      ? origin
      : "https://elkiilanihamza-droid.github.io",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "Content-Type": "application/json",
  };
}

function response(request: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: headers(request),
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: headers(request) });
  if (request.method !== "POST") return response(request, 405, { error: "Méthode non autorisée." });
  const origin = request.headers.get("Origin");
  if (origin && !allowedOrigins.has(origin)) {
    return response(request, 403, { error: "Origine non autorisée." });
  }

  const projectUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!projectUrl || !anonKey || !serviceRoleKey) {
    console.error("Configuration Supabase manquante pour la connexion par nom d’utilisateur.");
    return response(request, 500, { error: "Le service de connexion n’est pas configuré." });
  }

  let input: { username?: unknown; password?: unknown };
  try {
    input = await request.json();
  } catch {
    return response(request, 400, { error: "Requête JSON invalide." });
  }

  const username = typeof input.username === "string" ? input.username.trim() : "";
  const password = typeof input.password === "string" ? input.password : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{2,31}$/.test(username) || !password || password.length > 1024) {
    return response(request, 401, { error: "Nom d’utilisateur ou mot de passe incorrect." });
  }

  const admin = createClient(projectUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: profile, error: lookupError } = await admin
    .from("profiles")
    .select("email")
    .ilike("username", username)
    .maybeSingle();
  if (lookupError) {
    console.error("Recherche du nom d’utilisateur impossible:", lookupError.message);
    return response(request, 503, { error: "Connexion temporairement indisponible." });
  }
  if (!profile?.email) {
    return response(request, 401, { error: "Nom d’utilisateur ou mot de passe incorrect." });
  }

  let authResponse: Response;
  try {
    authResponse = await fetch(`${projectUrl}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ email: profile.email, password }),
    });
  } catch {
    return response(request, 502, { error: "Connexion au service d’authentification impossible." });
  }

  if (authResponse.status === 429) {
    return response(request, 429, { error: "Trop de tentatives. Patientez quelques minutes avant de réessayer." });
  }
  if (authResponse.status === 400 || authResponse.status === 401) {
    return response(request, 401, { error: "Nom d’utilisateur ou mot de passe incorrect." });
  }
  if (!authResponse.ok) {
    console.error("Le service Supabase Auth a refusé une tentative de connexion.");
    return response(request, 502, { error: "Connexion au service d’authentification impossible." });
  }

  let tokens: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; expires_at?: unknown; token_type?: unknown };
  try {
    tokens = await authResponse.json();
  } catch {
    return response(request, 502, { error: "Réponse d’authentification invalide." });
  }
  if (typeof tokens.access_token !== "string" || typeof tokens.refresh_token !== "string") {
    return response(request, 502, { error: "Réponse d’authentification invalide." });
  }

  return response(request, 200, {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expires_in: tokens.expires_in,
    expires_at: tokens.expires_at,
    token_type: tokens.token_type,
  });
});
