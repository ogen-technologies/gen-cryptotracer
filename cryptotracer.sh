#!/bin/sh
set -eu
CDPATH= cd -P "$(dirname "$0")"

say() {
  case ${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}} in
    fr*) printf '%s\n' "$2" ;;
    *)   printf '%s\n' "$1" ;;
  esac
}

help() {
  say 'Run ./cryptotracer.sh in a terminal to open the menu.' \
      'Lancez ./cryptotracer.sh dans un terminal pour ouvrir le menu.'
  say '  start                  Start all four services' '  start                  Démarrer les quatre services'
  say '  start --no-simulation  Run with the simulation worker stopped' \
      '  start --no-simulation  Démarrer avec le service de simulation à l’arrêt'
  say '  status                 Show service status and the console URL' \
      '  status                 Afficher l’état des services et l’adresse de la console'
  say '  update                 Rebuild with the current source and keep stopped services stopped' \
      '  update                 Reconstruire depuis les sources en conservant les services arrêtés'
  say '  stop                   Stop the services and keep cases and exports' \
      '  stop                   Arrêter les services et conserver les dossiers et exports'
}

menu() {
  while :; do
    printf '\nCryptoTracer\n'
    say '  1  Start all services' '  1  Démarrer tous les services'
    say '  2  Start with simulation off' '  2  Démarrer avec la simulation à l’arrêt'
    say '  3  Show status' '  3  Voir l’état des services'
    say '  4  Update and keep stopped services stopped' '  4  Mettre à jour en conservant les services arrêtés'
    say '  5  Stop all services' '  5  Arrêter tous les services'
    say '  0  Quit' '  0  Quitter'
    printf '> '
    IFS= read -r choice || return 0
    case "$choice" in
      1) set -- start ;;
      2) set -- start --no-simulation ;;
      3) set -- status ;;
      4) set -- update ;;
      5) set -- stop ;;
      0|q) return 0 ;;
      *) say 'Choose a number from 0 to 5.' 'Choisissez un numéro de 0 à 5.'; continue ;;
    esac
    # Give each command its own shell so a failed preflight aborts that action.
    sh ./cryptotracer.sh "$@" || say 'Command failed.' 'La commande a échoué.' >&2
  done
}

if [ "$#" -eq 0 ]; then
  if [ -t 0 ]; then menu; else help; fi
  exit 0
fi
action=$1
shift
case "$action" in
  start)
    if [ "${1:-}" = --no-simulation ]; then action=start-without-simulation; shift; fi ;;
  status|stop|update|help|-h|--help) ;;
  *) help >&2; exit 2 ;;
esac
if [ "$#" -gt 0 ]; then help >&2; exit 2; fi
case "$action" in help|-h|--help) help; exit 0 ;; esac

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  say 'Install Docker with Compose 2.24 or newer. Open START.html for setup instructions.' \
      'Installez Docker avec Compose 2.24 ou plus récent. Ouvrez START.html pour suivre les étapes.' >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  say 'Cannot reach Docker. Start Docker Desktop or check access to Docker Engine, then try again.' \
      'Docker est inaccessible. Démarrez Docker Desktop ou vérifiez l’accès à Docker Engine, puis réessayez.' >&2
  exit 1
fi

project=gen-cryptotracer
if [ "${COMPOSE_PROJECT_NAME:-$project}" != "$project" ]; then
  say "Use the $project Compose project to reuse the existing case volumes." \
      "Utilisez le projet Compose $project pour retrouver les volumes des enquêtes." >&2
  exit 1
fi
compose() { docker compose -p "$project" -f compose.yaml "$@"; }
status() {
  compose ps -a
  console_id=$(compose ps -q --status running console)
  if [ -n "$console_id" ]; then
    address=$(compose port console 4173)
    printf 'Console · PostgreSQL · http://%s\n' "$address"
  fi
}
case "$action" in
  status) status; exit 0 ;;
  stop) compose stop; exit 0 ;;
esac

compose config --quiet
services='database console collecte simulation'
running=''
stopped=''
simulation_state=missing
legacy_mounts=0
legacy_image=
# Check ownership and mounts before creating or replacing containers.
for service in $services; do
  name="$project-$service-1"
  existing=$(docker container ls -a --filter "name=^/$name$" -q)
  duplicates=$(docker container ls -a --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$service" --format '{{.Names}}')
  if [ -n "$duplicates" ] && [ "$duplicates" != "$name" ]; then
    say "Unexpected container for $service in project $project. Inspect the service status." \
        "Conteneur inattendu pour $service dans le projet $project. Vérifiez l’état des services." >&2
    exit 1
  fi
  if [ -n "$existing" ]; then
    owner=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}' "$existing")
    if [ "$owner" != "$project/$service" ]; then
      say "$name belongs to a different deployment." "$name appartient à une autre installation." >&2
      exit 1
    fi
    case "$service" in
      database|console)
        if [ "$service" = database ]; then
          mount=/var/lib/postgresql/data
          volume=atlas-v3
          previous=dossiers
        else
          mount=/app/exports
          volume=exports-v3
          previous=transmissions
        fi
        current=$(docker inspect -f "{{range .Mounts}}{{if eq .Destination \"$mount\"}}{{.Name}}{{end}}{{end}}" "$existing")
        if [ "$current" = "${project}_$previous" ] && [ "$action" = update ]; then
          legacy_mounts=$((legacy_mounts + 1))
          if [ "$service" = console ]; then legacy_image=$(docker inspect -f '{{.Image}}' "$existing"); fi
        elif [ "$current" != "${project}_$volume" ]; then
          say "Unexpected volume at $name:$mount." "Volume inattendu dans $name à l’emplacement $mount." >&2
          exit 1
        fi ;;
    esac
    state=$(docker inspect -f '{{.State.Running}}' "$existing")
    if [ "$service" = simulation ]; then simulation_state=$state; fi
    if [ "$state" = false ]; then stopped="$stopped $service"; continue; fi
  fi
  running="$running $service"
done
for volume in atlas-v3 exports-v3 storage-status; do
  name="${project}_$volume"
  existing=$(docker volume ls --filter "name=^$name$" -q)
  if [ -n "$existing" ]; then
    owner=$(docker volume inspect -f '{{index .Labels "com.docker.compose.project"}}/{{index .Labels "com.docker.compose.volume"}}' "$name")
    if [ "$owner" != "$project/$volume" ]; then
      say "Unexpected owner for volume $name." "Propriétaire inattendu pour le volume $name." >&2
      exit 1
    fi
  fi
done

if [ "$legacy_mounts" -gt 0 ]; then
  # Preserve the image actually running against the old volumes, including on an interrupted update.
  if [ -n "$legacy_image" ] && ! docker image inspect "$project:pre-atlas-v3" >/dev/null 2>&1; then
    docker image tag "$legacy_image" "$project:pre-atlas-v3"
  fi
fi
image=$(compose config --images | awk -v prefix="$project:" 'index($0, prefix) == 1 {print; exit}')
if [ "$action" = update ] || ! docker image inspect "$image" >/dev/null 2>&1; then
  compose build console
fi
case "$action" in
  # Only "update" replaces installed containers. A start must reuse the
  # running console and collector even if a newer image has been built.
  start) compose up -d --wait --no-build --no-recreate $services ;;
  start-without-simulation)
    case "$simulation_state" in
      true) compose stop simulation ;;
      # Record the choice on a fresh install so subsequent updates keep the worker off.
      missing) compose up --no-start --no-deps --no-build simulation ;;
    esac
    compose up -d --wait --no-build --no-recreate database console collecte ;;
  update)
    if [ "$legacy_mounts" -gt 0 ]; then
      compose stop collecte simulation console
    fi
    if [ -n "$stopped" ]; then compose up --no-start --no-deps --no-build $stopped; fi
    case " $running " in *" database "*) compose up -d --no-deps --no-build --wait database ;; esac
    if [ -n "$running" ]; then compose up -d --no-deps --no-build --wait $running; fi ;;
esac
status
