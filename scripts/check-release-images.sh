#!/usr/bin/env bash

set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

usage() {
  echo 'Usage: npm run security:images -- [all|picr|ping]'
  echo 'Build fresh amd64/arm64 images and run the release vulnerability gate without exceptions.'
  echo 'Defaults to both images. Requires installed build dependencies, Docker, Buildx and arm64 emulation.'
  echo 'Reports and logs are saved under .scratch/image-security/. Nothing is published.'
}

if [[ "${1:-}" == '--help' || "${1:-}" == '-h' ]]; then
  usage
  exit 0
fi

selection="${1:-all}"
if [[ $# -gt 1 || ! "$selection" =~ ^(all|picr|ping)$ ]]; then
  usage >&2
  exit 2
fi

docker info >/dev/null
builder_details="$(docker buildx inspect --bootstrap)"
if [[ "$builder_details" != *linux/arm64* || "$builder_details" != *linux/amd64* ]]; then
  echo 'The selected Buildx builder must support linux/amd64 and linux/arm64.' >&2
  echo 'On an amd64 host, enable arm64 emulation once with:' >&2
  echo '  docker run --privileged --rm tonistiigi/binfmt --install arm64' >&2
  exit 1
fi

# Use the same scanner version as publication, without maintaining a second pin.
trivy_version="$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const action = readFileSync(".github/actions/publish-image/action.yml", "utf8");
  const versions = [...new Set([...action.matchAll(/^\s+version: v(\d+\.\d+\.\d+)\s*$/gm)].map(match => match[1]))];
  if (versions.length !== 1) throw new Error("Expected one Trivy version in publish-image/action.yml");
  console.log(versions[0]);
')"
trivy_image="ghcr.io/aquasecurity/trivy:$trivy_version"
report_dir=".scratch/image-security/$(date -u +%Y%m%dT%H%M%SZ)-$$"
mkdir -p "$report_dir"
echo "Logs and reports: $report_dir"

run_logged() {
  local log="$1"
  shift
  if "$@" >"$log" 2>&1; then
    return 0
  else
    local status=$?
    tail -n 60 "$log" >&2
    return "$status"
  fi
}

if [[ "$selection" == 'all' || "$selection" == 'picr' ]]; then
  echo 'Building current PICR release artifacts...'
  run_logged "$report_dir/backend-build.log" npm --prefix backend run build
  run_logged "$report_dir/lightroom-build.log" npm run build:lightroom
  run_logged "$report_dir/frontend-build.log" npm --prefix frontend run build
fi

echo "Updating the Trivy $trivy_version vulnerability database..."
run_logged "$report_dir/trivy-db.log" docker run --rm \
  -v picr-local-trivy-cache:/cache \
  "$trivy_image" image --download-db-only --cache-dir /cache

images=(picr ping)
if [[ "$selection" != 'all' ]]; then
  images=("$selection")
fi

failed=0
printf 'image\tarchitecture\tresult\n' >"$report_dir/results.tsv"
for image in "${images[@]}"; do
  dockerfile='Dockerfile'
  version_arg="PICR_VERSION=$(node -p "require('./package.json').version")"
  tag_prefix='picr-local-security'
  if [[ "$image" == 'ping' ]]; then
    dockerfile='ping/Dockerfile'
    version_arg="PICR_PING_VERSION=$(node -p "require('./ping/package.json').version")"
    tag_prefix='picr-ping-local-security'
  fi

  for arch in amd64 arm64; do
    tag="$tag_prefix:$arch"
    echo "Building $image ($arch) with --pull --no-cache..."
    run_logged "$report_dir/build-$image-$arch.log" docker buildx build \
      --platform "linux/$arch" --pull --no-cache --load \
      --file "$dockerfile" --build-arg "$version_arg" --tag "$tag" .

    if [[ "$image" == 'picr' ]]; then
      echo "Verifying password hashing ($arch)..."
      run_logged "$report_dir/verify-$image-$arch.log" docker run --rm \
        --platform "linux/$arch" "$tag" node server/backend/scripts/verifyPasswordHashing.js
    fi

    echo "Scanning $image ($arch), with no vulnerability exceptions..."
    # The release gate blocks fixable HIGH/CRITICAL OS and library findings.
    # /dev/null explicitly prevents Trivy from reading any ignore file.
    if docker run --rm \
      -v /var/run/docker.sock:/var/run/docker.sock \
      -v picr-local-trivy-cache:/cache \
      "$trivy_image" image --cache-dir /cache --image-src docker \
      --platform "linux/$arch" --scanners vuln --pkg-types os,library \
      --severity HIGH,CRITICAL --ignore-unfixed --ignorefile /dev/null \
      --exit-code 1 --timeout 15m --format json "$tag" \
      >"$report_dir/scan-$image-$arch.json" 2>"$report_dir/scan-$image-$arch.log"; then
      echo "PASS: $image ($arch)"
      printf '%s\t%s\tPASS\n' "$image" "$arch" >>"$report_dir/results.tsv"
    else
      status=$?
      failed=1
      echo "FAIL: $image ($arch), scanner exit $status" >&2
      cat "$report_dir/scan-$image-$arch.log" >&2
      printf '%s\t%s\tFAIL\n' "$image" "$arch" >>"$report_dir/results.tsv"
      # Findings are validation feedback: report them and check the other images.
      # An incomplete report means the scanner itself failed; stop that run.
      if ! node --input-type=module -e '
        import { readFileSync } from "node:fs";
        const report = JSON.parse(readFileSync(process.argv[1], "utf8"));
        if (report.SchemaVersion !== 2 || !report.Metadata) process.exit(1);
      ' "$report_dir/scan-$image-$arch.json"; then
        exit "$status"
      fi
    fi
  done
done

echo "Results: $report_dir/results.tsv"
echo 'Images remain local. No registry push or release was performed.'
exit "$failed"
