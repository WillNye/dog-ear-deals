#!/bin/sh
# run.sh with the local factory (fake SSM client); the same uvicorn flags and port.
set -eu
exec python3 -m uvicorn --factory local_entry:app --host 0.0.0.0 --port 8080 --no-access-log
