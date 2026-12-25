import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return response(405, { error: "Méthode non autorisée." });

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) return response(401, { error: "Connexion requise." });

  const projectUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!projectUrl || !anonKey || !serviceRoleKey) {
    console.error("Configuration secrète de la fonction manquante.");
    return response(500, { error: "La fonction d’invitation n’est pas configurée dans Supabase." });
  }

  const authResponse = await fetch(`${projectUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authorization },
  });
  if (!authResponse.ok) return response(401, { error: "Session expirée. Reconnectez-vous." });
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
    return response(500, { error: "Vérification du rôle impossible." });
  }
  if (profile?.role !== "admin") return response(403, { error: "Action réservée à l’administrateur." });

  let input: { email?: unknown; full_name?: unknown; username?: unknown };
  try {
    input = await request.json();
  } catch {
    return response(400, { error: "Requête JSON invalide." });
  }

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const fullName = typeof input.full_name === "string" ? input.full_name.trim() : "";
  const username = typeof input.username === "string" ? input.username.trim() : "";
  const appSiteUrl = Deno.env.get("APP_SITE_URL") ??
    "https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return response(400, { error: "Adresse e-mail invalide." });
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{2,31}$/.test(username)) {
    return response(400, { error: "Le nom d’utilisateur doit contenir 3 à 32 caractères : lettres, chiffres, points ou tirets." });
  }
  if (fullName.length > 120) return response(400, { error: "Le nom ne peut pas dépasser 120 caractères." });
  const { data: existingUsername, error: usernameError } = await admin
    .from("profiles")
    .select("id")
    .ilike("username", username)
    .maybeSingle();
  if (usernameError) {
    console.error("Vérification de l’unicité du nom d’utilisateur impossible:", usernameError.message);
    return response(500, { error: "Vérification du nom d’utilisateur impossible." });
  }
  if (existingUsername) return response(409, { error: "Ce nom d’utilisateur est déjà utilisé." });

  const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
    data: { username, ...(fullName ? { full_name: fullName } : {}) },
    redirectTo: appSiteUrl,
  });
  if (error) {
    console.error("Invitation Auth impossible:", error.message);
    return response(400, { error: "Invitation impossible : " + error.message });
  }
  return response(201, { id: data.user.id, email: data.user.email, username });
});
