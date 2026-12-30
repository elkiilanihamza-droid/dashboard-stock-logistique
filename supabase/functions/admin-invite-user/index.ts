import { createClient } from "npm:@supabase/supabase-js@2";

const defaultOrigin = "https://elkiilanihamza-droid.github.io";
const appSiteUrl = Deno.env.get("APP_SITE_URL");
let appOrigin = "";
if (appSiteUrl) {
  try { appOrigin = new URL(appSiteUrl).origin; } catch {}
}
const allowedOrigins = new Set([
  defaultOrigin,
  appOrigin,
  ...((Deno.env.get("APP_ALLOWED_ORIGINS") || "").split(",").map(origin => {
    try { return new URL(origin.trim()).origin; } catch { return ""; }
  }).filter(Boolean)),
].filter(Boolean));

function corsHeaders(origin: string | null) {
  let normalizedOrigin = "";
  if (origin) {
    try { normalizedOrigin = new URL(origin).origin; } catch {}
  }
  return {
    "Access-Control-Allow-Origin": allowedOrigins.has(normalizedOrigin) ? normalizedOrigin : "null",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

function response(status: number, body: Record<string, unknown>, origin: string | null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (origin && corsHeaders(origin)["Access-Control-Allow-Origin"] === "null") {
    return response(403, { error: "Origine non autorisée." }, origin);
  }
  if (request.method !== "POST") return response(405, { error: "Méthode non autorisée." }, origin);

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return response(401, { error: "Connexion requise." }, origin);

  const projectUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!projectUrl || !anonKey || !serviceRoleKey) {
    console.error("Configuration secrète de la fonction manquante.");
    return response(500, { error: "La fonction d’invitation n’est pas configurée dans Supabase." }, origin);
  }

  const authResponse = await fetch(`${projectUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authorization },
  });
  if (!authResponse.ok) return response(401, { error: "Session expirée. Reconnectez-vous." }, origin);
  const user = await authResponse.json();

  const admin = createClient(projectUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  if (profileError) {
    console.error("Impossible de vérifier le rôle du demandeur:", profileError.message);
    return response(500, { error: "Vérification du rôle impossible." }, origin);
  }
  if (profile?.role !== "admin") return response(403, { error: "Action réservée à l’administrateur." }, origin);

  let input: { email?: unknown; full_name?: unknown };
  try {
    input = await request.json();
  } catch {
    return response(400, { error: "Requête JSON invalide." }, origin);
  }

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const fullName = typeof input.full_name === "string" ? input.full_name.trim() : "";
  const appSiteUrl = Deno.env.get("APP_SITE_URL") ??
    "https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return response(400, { error: "Adresse e-mail invalide." }, origin);
  }
  if (fullName.length > 120) return response(400, { error: "Le nom ne peut pas dépasser 120 caractères." }, origin);

  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: fullName ? { full_name: fullName } : {},
    redirectTo: appSiteUrl,
  });
  if (error) {
    console.error("Invitation Auth impossible:", error.message);
    return response(400, { error: "Invitation impossible. Le compte existe peut-être déjà ou le fournisseur refuse la demande." }, origin);
  }
  return response(201, { id: data.user.id, email: data.user.email }, origin);
});
