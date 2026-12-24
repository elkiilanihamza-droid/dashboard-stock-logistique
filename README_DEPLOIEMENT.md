# Déploiement indépendant de Claude.ai : Netlify (ou Vercel) + Supabase

**État : préparé, NON déployé, NON testé contre un vrai projet Supabase.**
Ce dossier contient tout le nécessaire. Tant que vous n'avez pas exécuté la liste de contrôle de l'étape 7,
considérez que le site n'est pas en ligne et que la persistance n'est pas démontrée.

## Architecture

| Rôle | Service | Pourquoi |
|---|---|---|
| Site (HTML/JS statique) | Netlify ou Vercel | HTTPS automatique, URL stable, domaine personnalisé possible, gratuit pour ce volume |
| Base de données persistante | Supabase (PostgreSQL) | Une seule base partagée par tous les ordinateurs |
| Connexion et rôles | Supabase Auth + table `profiles` + sécurité par ligne (RLS) | Indépendant de Claude.ai ; la règle « seul l'administrateur écrit » est appliquée par la base, pas seulement par l'interface |
| Sauvegardes | GitHub Actions (`.github/workflows/backup.yml`) | Export quotidien `pg_dump` conservé 30 jours |

Le navigateur ne contient que l'URL du projet et la clé publique « anon ». Elle ne donne accès à rien sans connexion.
**Ne jamais** mettre la clé `service_role` ni un mot de passe dans `public/`.

## Étapes

### 1. Créer le projet Supabase
1. Créez un compte sur supabase.com, puis « New project » (choisissez une région européenne, notez le mot de passe de la base dans un gestionnaire de mots de passe).
2. **SQL Editor > New query** : collez le contenu de `supabase/schema.sql`, cliquez **Run**.
3. **Authentication > Providers > Email** : désactivez « Allow new users to sign up » (personne ne peut s'inscrire seul). Activez si possible une longueur minimale de mot de passe de 12.
4. **Authentication > Users > Add user** : créez d'abord **votre compte** (il devient automatiquement `admin`), puis les comptes de consultation (rôle `viewer` par défaut).
5. Pour promouvoir un compte : SQL Editor : `update public.profiles set role = 'admin' where email = 'prenom.nom@exemple.com';`

### 2. Renseigner la configuration
Dans `public/js/config.js` : `SUPABASE_URL` et `SUPABASE_ANON_KEY` (Project Settings > API : « Project URL » et clé **anon public**).

### 3. Publier le site
- **Netlify** : « Add new site > Deploy manually » : glissez le dossier `public` (ou reliez un dépôt Git privé ; `netlify.toml` est déjà prêt).
- **Vercel** : « Add New > Project » depuis un dépôt Git privé ; `vercel.json` est déjà prêt (aucune commande de build).
- **GitHub Pages** : reliez le dépôt GitHub, puis dans **Settings > Pages**, choisissez **GitHub Actions** comme source. Le workflow `.github/workflows/pages.yml` publie automatiquement le dossier `public` après chaque push sur `main`. L'adresse sera `https://<utilisateur>.github.io/<nom-du-dépôt>/`.
- HTTPS est activé automatiquement. Pour une adresse à vous (ex. `stock.votre-domaine.ma`) : Domain settings > Add custom domain, puis créez l'enregistrement DNS indiqué chez votre registraire. La disponibilité d'un nom de domaine se vérifie chez le registraire.

### 4. Reprendre vos données actuelles
Dans la version Claude actuelle : page **Historique > Exporter toutes les données (JSON)**. Dans le nouveau site, en administrateur : **Historique > Restaurer depuis une sauvegarde…**. Les extractions sont ajoutées sans rien écraser.

### 5. Sauvegardes automatiques
1. Créez un dépôt GitHub **privé** contenant ce dossier.
2. Settings > Secrets and variables > Actions > New secret : `SUPABASE_DB_URL` (Supabase > Project Settings > Database > Connection string, mode « Session pooler », avec votre mot de passe de base).
3. Onglet Actions > « Sauvegarde base de données » > Run workflow, vérifiez qu'un fichier `backup.dump` est produit. Restauration : `pg_restore --no-owner -d "<url>" backup.dump`.
4. Les offres payantes de Supabase ajoutent des sauvegardes quotidiennes et la restauration à un instant donné.

### 6. Points d'attention
- Les projets Supabase gratuits peuvent être mis en pause après une période sans activité (vérifiez les conditions de l'offre en vigueur). Pour un usage quotidien en production, l'offre payante est recommandée.
- Les lignes importées sont stockées au format JSON dans `extraction_rows` (blocs de 2 000 lignes).
- Le journal d'audit est en ajout seul (aucune règle de modification ni de suppression) et lisible par les administrateurs uniquement. Les comptes en consultation peuvent y inscrire leurs exports (un compte consultation ne peut rien d'autre).

### 7. Liste de contrôle avant de déclarer le site « en ligne »
Cochez chaque ligne **sur le vrai site**, depuis un second ordinateur :
- [ ] L'adresse https://… s'ouvre sans avertissement de certificat et affiche l'écran de connexion (et rien d'autre sans connexion).
- [ ] Connexion administrateur : import d'un fichier Excel, l'extraction apparaît dans l'historique.
- [ ] Fermer le navigateur, rouvrir, se reconnecter : l'extraction est toujours là.
- [ ] Sur un autre ordinateur, avec un autre compte : mêmes extractions et mêmes paramètres.
- [ ] Compte consultation : import, suppression, paramètres désactivés ; pas de page « Journal d'audit ».
- [ ] Dans Supabase > Table editor, `audit_log` contient vos opérations.
- [ ] Sans connexion, l'appel direct à l'API REST (`<URL>/rest/v1/extractions`) renvoie une erreur ou une liste vide.
- [ ] Le workflow de sauvegarde produit un fichier non vide.
- [ ] Les chiffres du premier fichier importé correspondent à la version Claude (stock réel, forfait 300, taux officiel).
