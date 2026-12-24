# Diagnostic préalable
Projet statique : public/index.html charge les bibliothèques locales, config, moteur stock, backend et app. Navigation par hash. Stock et authentification conservés. Les nouveaux KPI sont dans logistique.js ; stockage dans settings existant (une entrée JSON par import). Aucun changement de schéma nécessaire si la migration existante est appliquée et les rôles admin/member fonctionnent.

## Fichiers examinés
REC : Feuil1, 5 lignes de données, 20 colonnes. SHIFT en O, Q, S : déchargement, réception, rangement. Quantité réc en L ; refaite en M. État réception : Terminé. Shifts réception 1 et 2. 130 palettes reçues, 17 refaites (13,08 %).
EXP : Feuil1, 12 lignes, 18 colonnes. PLT en H ; 9 valeurs renseignées, 3 absentes. États Chargée, Préparée, Encours. Shift préparation et chargement distincts. Total PLT renseigné : 196. Les quantités ne sont pas des objectifs.
Les heures entrée/sortie sont des heures seules : débit calculé uniquement si sortie > entrée, même jour supposé. Pas de déduction de passage minuit. Vérifier les dates avant d'interpréter les résultats.
Les numéros de bon ne sont pas garantis uniques. Le même fichier binaire est détecté par empreinte ; un export modifié peut contenir des lignes déjà importées. Vérifier avant validation.

## Limites
Pas de temps de travail effectif ni de quantité prévue ; pas de taux d'atteinte en palettes. Le comptage multiple d'une palette refaite n'est pas confirmé. Les quantités manquantes ne valent pas zéro. Les catégories de reprise ne sont pas déduites automatiquement.
