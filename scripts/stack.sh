#!/bin/sh
# Preserve the original install/update command for existing installations.
exec sh "$(dirname "$0")/../cryptotracer.sh" update "$@"
