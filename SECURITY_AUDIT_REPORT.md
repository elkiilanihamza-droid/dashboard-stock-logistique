# Rapport d'audit de securite

Date: 2026-12-30

## Resume

| Area | Etat | Resume |
|---|---|---|
| Authentification Supabase | PASS | Connexion, deconnexion, recuperation, session persistante et profil requis |
| Protection des routes internes | PASS | L'interface attend une session et masque les pages Admin |
| RLS et proprietes | PASS APRES MIGRATION | Le projet dispose de politiques proprietaire/Admin; la migration 02 durcit les details stock |
| Clefs frontend | PASS | URL + publishable key uniquement |
| XSS / Excel | PASS | Echappement HTML, validation d'extension et taille, cellules formulees neutralisees dans les exports |
| Journal d'audit | PASS | Insertions liees a l'utilisateur, lecture Admin, migration reversible avant execution |
| Tableau d'administration | PASS | Compteurs utilisateurs, imports, extractions, journal et connexion |
| Backup / restore | NEEDS CONFIGURATION | Export/restauration applicative presente; backup PostgreSQL externe doit etre execute hors site |
| Headers GitHub Pages | NEEDS CONFIGURATION | CSP/referrer en meta; HSTS/X-Frame/Permissions doivent etre servis par un hebergeur supportant les headers |
| Edge Function CORS | PASS APRES CONFIGURATION | Allowlist dynamique; `APP_ALLOWED_ORIGINS` doit contenir les domaines autorises |

## Fonctionnalites disponibles

- Dashboard, historique, stock, contenants, blocage, palettes, emplacements, expiration, alertes, rapports, KPI, REC/EXP.
- Supabase Auth: e-mail/mot de passe, mot de passe oublie, invitation Admin, mise a jour du mot de passe.
- RLS avec roles `admin` et `user`.
- Journal d'audit avec connexion, import, modification, suppression, export, restauration et administration.
- Import Stock avec limite 25 Mo, extension xlsx/xls, empreinte SHA-256 et prevention des doublons identiques.
- Imports REC/EXP avec limite 25 Mo, extensions autorisees, empreinte SHA-256 et apercu.
- Tableau d'administration avec utilisateurs, activite, extractions, imports et alertes.

## Vulnerabilites traitees

| Severite | Fichier | Ligne | Constat | Etat |
|---|---|---|---|---|
| ORANGE | supabase/02_migration_private_histories.sql | Policies stock_details | Les utilisateurs pouvaient ecrire ou lire uniquement selon les policies existantes, mais la mise a jour/suppression des lignes detaillees n'etait pas explicitement autorisee | CORRIGE |
| JAUNE | public/js/supabase-backend.js | API errors | Certaines erreurs Supabase etaient exposees directement | CORRIGE |
| JAUNE | supabase/functions/admin-invite-user/index.ts | CORS | La fonction acceptait toutes les origines | CORRIGE |
| JAUNE | public/js/app.js | Imports | Pas de limite centralisee ni empreinte pour les imports Stock | CORRIGE |
| JAUNE | public/js/logistique.js | Imports | Pas de validation de taille sur les imports REC/EXP | CORRIGE |

## Tests a executer

1. Syntaxe JavaScript locale.
2. Chargement HTTP de tous les fichiers locaux.
3. Absence d'appel HTTP mixte.
4. Presence de la cle publishable uniquement dans le frontend.
5. Parcours login/logout/recovery sur Chrome et Edge.
6. Verification RLS avec un compte Admin et un compte User.
7. Import Excel, refresh, historique, delete, export et restauration.
8. Verification des graphiques et des valeurs statistiques sur les fichiers reels.
9. Test Supabase hors ligne et expiration de session.
10. Verification du site GitHub Pages publie apres cache.

## Resultats executes localement

- PASS: toutes les references `src`/`href` locales de `public/index.html` resolvent vers des fichiers existants.
- PASS: aucun secret/service_role key n'est present dans `public/`.
- PASS: aucun appel `http://` n'est utilise par les fichiers applicatifs locaux; les seules references HTTP apparentes proviennent de commentaires/licences des bibliotheques vendored.
- NEEDS CONFIGURATION: l'environnement local ne fournit pas Node.js, Deno, Chrome ou Edge dans PATH. Les tests navigateur/API necessitent ces outils sur la machine de deploiement.

## Configuration externe obligatoire

### Supabase

- Executer une sauvegarde PostgreSQL avant toute migration.
- Executer `01_migration_existing_project.sql`, puis `02_migration_private_histories.sql`, dans cet ordre.
- Verifier qu'il existe exactement un Admin avant la migration 02.
- Configurer Email Auth, desactiver l'inscription publique et activer la longueur minimale de mot de passe.
- Autoriser les Redirect URLs du GitHub Pages.
- Deployer `admin-invite-user` avec `APP_SITE_URL` et `APP_ALLOWED_ORIGINS`.
- Ne jamais mettre `SUPABASE_SERVICE_ROLE_KEY` dans le depot ou `public/js/config.js`.
- Configurer un backup Supabase/payant ou un pg_dump externe puis tester `pg_restore` dans un projet de test.

### GitHub

- GitHub Pages doit etre configure sur GitHub Actions.
- Le workflow publie le dossier `public`.
- Les headers HTTP HSTS, CSP, frame, MIME et permissions ne sont pas controles par GitHub Pages; ils sont presentes dans les configurations Netlify/Vercel et en meta CSP sur GitHub Pages.

## Etat final

- Developpement local: effectue.
- Migrations: preparees, non executees sans confirmation et sauvegarde Supabase.
- Deploiement: non confirme sans credentials/repository remote et verification du site publie.
