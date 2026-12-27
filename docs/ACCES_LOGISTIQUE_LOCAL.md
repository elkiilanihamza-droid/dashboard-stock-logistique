# Accès aux espaces logistiques — intégration locale

L’administrateur choisit explicitement un profil dans les pages logistiques.
Son propre espace reste modifiable. Les espaces des autres profils sont présentés
en tableaux de consultation uniquement ; les objets imbriqués apparaissent en
JSON et les calculs automatiques ne sont pas lancés. Le choix reste dans le
stockage de session du navigateur. Les utilisateurs ordinaires n’ont pas de
sélecteur et continuent à utiliser leur propre espace.

Pour une base locale ou de test uniquement, les scripts 04 puis 05 définissent
le stockage et la sauvegarde. Appliquer également 06 après 04 et 05, notamment
si une ancienne version de 04 a déjà créé `admin_all` : elle autorisait les
écritures directes des administrateurs sur les autres espaces. Les politiques
de 06 conservent la lecture administrateur, mais réservent les écritures au
propriétaire ; la RPC de sauvegarde utilise toujours `auth.uid()`. Ne pas
appliquer ces scripts en production sans sauvegarde, revue et tests dédiés.

Vérifier sur une base de test avec deux utilisateurs et un administrateur :
lecture propre, refus de lecture croisée utilisateur, lecture croisée admin,
refus des insertions/modifications/suppressions croisées directes, sauvegarde
admin limitée à son propre espace et conflits de révision. Les tests navigateur
`public/tests/test-logistics-store.html` et `test-logistics-admin.html` ne
remplacent pas ces tests RLS réels.
