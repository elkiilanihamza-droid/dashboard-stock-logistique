# Déploiement indépendant de Claude.ai : Netlify (ou Vercel) + Supabase

**Cette modification locale n’a pas été publiée ni testée contre le projet Supabase réel.**
Le site GitHub Pages existant reste en ligne sur sa version publiée jusqu’au prochain déploiement.

## Architecture

| Rôle | Service | Pourquoi |
|---|---|---|
| Site (HTML/JS statique) | Netlify ou Vercel | HTTPS automatique, URL stable, domaine personnalisé possible, gratuit pour ce volume |
| Base de données persistante | Supabase (PostgreSQL) | Une seule base partagée par tous les ordinateurs |
| Connexion et rôles | Supabase Auth + table `profiles` + sécurité par ligne (RLS) | Les utilisateurs n’accèdent qu’à leurs données ; l’Admin voit tout et gère les rôles |
| Sauvegardes | Export PostgreSQL externe vérifié | Stocké hors du dépôt GitHub et des fichiers publiés |

Le navigateur ne contient que l'URL du projet et la clé publique « anon ». Elle ne donne accès à rien sans connexion.
**Ne jamais** mettre la clé `service_role` ni un mot de passe dans `public/`.

## Étapes

### 1. Préparer le projet Supabase existant
1. N’effacez pas le projet ni ses tables. Prenez une sauvegarde vérifiée.
2. Pour ce projet existant, exécutez `supabase/01_migration_existing_project.sql` si ce n’est pas déjà fait. Vérifiez qu’il existe exactement un profil Admin, puis exécutez `supabase/02_migration_private_histories.sql`. Le script s’arrête sans modifier les données s’il trouve zéro ou plusieurs Admins. Il conserve les lignes et attribue les anciennes extractions stock à l’Admin unique. Ne lancez pas `schema.sql` sur cette base : il décrit un modèle antérieur différent.
3. **Authentication > Providers > Email** : désactivez « Allow new users to sign up » (personne ne peut s'inscrire seul). Activez si possible une longueur minimale de mot de passe de 12.
4. Conservez les comptes Admin et User existants. Après validation de la sauvegarde, examinez `supabase/03_migration_usernames.sql` avant de l’exécuter : il ajoute un champ de nom d’utilisateur facultatif, son index unique insensible à la casse et transmet le nom d’utilisateur des futures invitations au profil. Il ne met à jour aucun profil existant ni aucun rôle. N’exécutez pas ce script sans accord explicite.
5. Déployez les fonctions Edge depuis ce dépôt après la migration :
   - `supabase functions deploy username-login` (la configuration du dépôt désactive la vérification JWT uniquement pour cette fonction de connexion publique).
   - `supabase functions deploy admin-invite-user` (conservez la vérification JWT activée).
   Les fonctions utilisent les variables Supabase côté serveur ; la clé `service_role` doit rester dans l’environnement Supabase et ne jamais être ajoutée à GitHub ou au navigateur. `APP_SITE_URL` est facultative ; si elle est définie, autorisez-la aussi dans Redirect URLs. Sans fonction déployée, l’invitation d’utilisateurs depuis le site n’est pas disponible.
6. Une fois le champ ajouté, l’Admin doit attribuer un nom d’utilisateur distinct à chaque compte existant dans « Gestion des utilisateurs », tout en restant connecté. Les nouveaux comptes invités reçoivent le rôle `user` et le nom indiqué dans le formulaire. La connexion utilise le nom d’utilisateur ; la récupération du mot de passe continue d’utiliser l’adresse e-mail liée au compte.

7. Pour l'intégration logistique, validez d'abord `supabase/04_logistics_workspace.sql` puis `supabase/05_logistics_atomic_save.sql` sur une branche Supabase de test. Si une ancienne version de 04 a déjà été appliquée, validez aussi `supabase/06_logistics_admin_read_only.sql`. Ces migrations ajoutent un espace par compte sans modifier les anciennes extractions. Ne les appliquez en production qu'après une sauvegarde récente vérifiée et les tests de bout en bout.

### 2. Renseigner la configuration
Dans `public/js/config.js` : `SUPABASE_URL` et `SUPABASE_ANON_KEY` (Project Settings > API : « Project URL » et clé **anon public**).

Dans **Authentication > URL Configuration > Redirect URLs**, autorisez `https://elkiilanihamza-droid.github.io/dashboard-stock-logistique/` et, au besoin, l’adresse de développement. La récupération de mot de passe redirige vers cette URL avec le sous-chemin du dépôt et continue d’utiliser l’adresse e-mail du compte. Vérifiez aussi la configuration d’e-mail/SMTP Supabase.

### 3. Publier le site
- **Netlify** : « Add new site > Deploy manually » : glissez le dossier `public` (ou reliez un dépôt Git privé ; `netlify.toml` est déjà prêt).
- **Vercel** : « Add New > Project » depuis un dépôt Git privé ; `vercel.json` est déjà prêt (aucune commande de build).
- **GitHub Pages** : reliez le dépôt GitHub, puis dans **Settings > Pages**, choisissez **GitHub Actions** comme source. Le workflow `.github/workflows/pages.yml` publie automatiquement le dossier `public` après chaque push sur `main`. L'adresse sera `https://<utilisateur>.github.io/<nom-du-dépôt>/`.
- HTTPS est activé automatiquement. Pour une adresse à vous (ex. `stock.votre-domaine.ma`) : Domain settings > Add custom domain, puis créez l'enregistrement DNS indiqué chez votre registraire. La disponibilité d'un nom de domaine se vérifie chez le registraire.

### 4. Données historiques
La migration ne supprime pas les extractions existantes. Comme l’ancien schéma ne mémorisait pas leur auteur, elles sont attribuées à l’Admin indiqué. Les anciens imports REC/EXP restent conservés dans `settings`, lisibles uniquement par Admin, avec auteur inconnu.

### 5. Sauvegarde avant migration
Avant toute migration, vérifiez qu'une sauvegarde récente de la base est disponible et récupérable. Une sauvegarde de base n'inclut pas les objets Supabase Storage : sauvegardez-les séparément s'ils sont utilisés. Un changement de plan ne prouve pas à lui seul qu'une restauration a été vérifiée.

Vous pouvez aussi créer une sauvegarde PostgreSQL externe avec `pg_dump` depuis une machine de confiance. Récupérez l’hôte, le port, le nom de base et l’utilisateur dans Supabase > Connect ; n’incluez pas le mot de passe dans la commande afin que `pg_dump` le demande interactivement.

Exemple (remplacez les valeurs et stockez le fichier hors du dépôt, dans un emplacement protégé) :

```powershell
pg_dump --format=custom --file="D:\SupabaseBackups\dashboard-stock.dump" "host=<HOST> port=<PORT> dbname=postgres user=<USER> sslmode=require"
pg_restore --list "D:\SupabaseBackups\dashboard-stock.dump"
```

Vérifiez que le fichier existe et que `pg_restore --list` l’ouvre. Idéalement, testez aussi la restauration dans un projet de test séparé. Ne placez jamais cette sauvegarde dans le dépôt, dans `public/`, ou dans un artefact GitHub. Cette étape n’a pas été exécutée par l’assistant.

Les données de la version expérimentale stockées dans IndexedDB sur une autre adresse ne sont pas transférées automatiquement vers Supabase. Conservez cette version et ses données tant qu'un transfert explicite n'a pas été effectué et vérifié.

### 6. Points d'attention
- Les projets Supabase gratuits peuvent être mis en pause après une période sans activité (vérifiez les conditions de l'offre en vigueur). Pour un usage quotidien en production, l'offre payante est recommandée.
- Les extractions stock sont associées à `owner_id`; leurs lignes sont protégées par RLS selon l’extraction parente. Les nouveaux imports REC/EXP sont enregistrés dans `logistics_imports`.
- Le deuxième script de migration attribue les extractions stock existantes à l’unique Admin, car l’ancien schéma ne conservait pas l’auteur. Les anciens imports REC/EXP restent disponibles uniquement à l’Admin et leur auteur n’est pas déductible.
- L’invitation d’un compte depuis l’application exige le déploiement de l’Edge Function ci-dessus. Les comptes reçoivent un e-mail d’invitation et le rôle User ; leur suppression n’est pas proposée afin de préserver leurs historiques.
- Le journal d'audit est en ajout seul et lisible par les administrateurs uniquement.

### 7. Liste de contrôle avant de déclarer le site « en ligne »
Cochez chaque ligne **sur le vrai site**, depuis un second ordinateur :
- [ ] L'adresse https://… s'ouvre sans avertissement de certificat et affiche l'écran de connexion (et rien d'autre sans connexion).
- [ ] Connexion administrateur : import d'un fichier Excel, l'extraction apparaît dans l'historique.
- [ ] Fermer le navigateur, rouvrir, se reconnecter : l'extraction est toujours là.
- [ ] User : ses propres extractions/imports uniquement ; les lectures directes des données d’un autre compte sont bloquées par RLS.
- [ ] Admin : historique global avec auteur visible, gestion des rôles et fonctions d’administration.
- [ ] Compte User : import Stock/REC/EXP et analyses personnelles ; paramètres et suppression réservés à Admin.
- [ ] Mot de passe oublié : l’e-mail redirige vers le sous-chemin GitHub Pages ; un lien expiré est clairement signalé.
- [ ] Dans Supabase > Table editor, `audit_log` contient vos opérations.
- [ ] Sans connexion, l'appel direct à l'API REST (`<URL>/rest/v1/extractions`) renvoie une erreur ou une liste vide.
- [ ] Le workflow de sauvegarde produit un fichier non vide.
- [ ] Les chiffres du premier fichier importé correspondent à la version actuelle (stock réel, forfait 300, taux officiel).
