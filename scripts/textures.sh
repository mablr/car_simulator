#!/bin/sh
# Packs CC0 photo materials from ambientCG into the two small files each surface needs.
# Usage: scripts/textures.sh <folder of unpacked 1K-JPG downloads>   (needs ImageMagick and avifenc)
#   <name>.avif     colour, with the shade in the crevices
#   <name>.nr.avif  red, green: slope of the surface; blue: roughness
set -e
from=$1
to=$(dirname "$0")/../public/textures

pack() { # name, source, size, folder
  in=$from/$2/x/$2_1K-JPG
  tmp=$(mktemp -d)
  shade="xc:white"
  [ -f "${in}_AmbientOcclusion.jpg" ] && shade="${in}_AmbientOcclusion.jpg"
  magick "${in}_Color.jpg" \( "$shade" -resize 1024x1024! -colorspace sRGB \) -compose multiply -composite -resize "$3x$3!" -strip "$tmp/c.png"
  magick \( "${in}_NormalGL.jpg" -channel R -separate +channel \) \( "${in}_NormalGL.jpg" -channel G -separate +channel \) \
    \( "${in}_Roughness.jpg" -colorspace gray \) -set colorspace sRGB -combine -resize "$3x$3!" -strip -define png:color-type=2 "$tmp/n.png"
  mkdir -p "$to/$4"
  avifenc -q 52 -s 4 -y 420 "$tmp/c.png" "$to/$4/$1.avif" >/dev/null
  avifenc -q 48 -s 4 -y 444 "$tmp/n.png" "$to/$4/$1.nr.avif" >/dev/null
  rm -r "$tmp"
}

for size in 1024 512; do
  while read -r name source; do
    pack "$name" "$source" $size $size &
  done <<LIST
asphalt Asphalt031
concrete Concrete034
stone Concrete048
setts PavingStones070
grass Grass004
sand Ground054
plaster Plaster001
rubble Bricks075A
slate RoofingTiles003
clay RoofingTiles014A
LIST
  wait
done
