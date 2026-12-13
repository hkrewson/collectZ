#!/usr/bin/env bash
set -euo pipefail

image="${1:?image name required}"
digest="${2:?build digest required}"
tags="${3:?published GHCR tags required}"
version="${RELEASE_VERSION:?release version required}"
minor="${MINOR_TAG:?moving minor tag required}"
source="ghcr.io/hkrewson/$image"
target="docker.io/hkrewson/$image"

if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  printf 'Invalid build digest for %s\n' "$image" >&2
  exit 1
fi

inspect_digest() {
  docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$1"
}

targets=()
version_found=false
while IFS= read -r ref; do
  [[ -n "$ref" ]] || continue
  if [[ "$ref" != "$source:"* ]]; then
    printf 'Unexpected GHCR tag for %s: %s\n' "$image" "$ref" >&2
    exit 1
  fi
  tag="${ref#"$source:"}"
  if [[ "$tag" == "$version" ]]; then
    version_found=true
  fi
  current="$(inspect_digest "$ref")"
  if [[ "$current" != "$digest" ]]; then
    if [[ "$tag" == latest || "$tag" == "$minor" ]]; then
      printf 'Skipping %s because GHCR moved it to a different release.\n' "$ref"
      continue
    fi
    printf '%s does not resolve to its build digest %s\n' "$ref" "$digest" >&2
    exit 1
  fi
  targets+=("--tag=$target:$tag")
done <<< "$tags"

if [[ "$version_found" != true ]]; then
  printf 'Missing release tag %s:%s\n' "$source" "$version" >&2
  exit 1
fi

docker buildx imagetools create --prefer-index=false "${targets[@]}" "$source@$digest"
for target_tag in "${targets[@]}"; do
  ref="${target_tag#--tag=}"
  actual="$(inspect_digest "$ref")"
  if [[ "$actual" != "$digest" ]]; then
    printf 'Digest mismatch for %s: expected %s, got %s\n' "$ref" "$digest" "$actual" >&2
    exit 1
  fi
  printf 'Verified %s → %s\n' "$ref" "$digest"
done
