#!/bin/bash
# For every case on the list not yet done: fetch it, convert it, capture its blocks in the viewer, lay in the labels, tidy up.
S=/tmp/claude-0/s/353964238383/scratchpad
one() { c=$1; [ -f $S/tf2/blocks/$c.s0.npz ] && return; [ -f $S/tf2/failed/$c ] && return
  if [ ! -d $S/tf2/dicom/$c ] || [ ! -f $S/tf2/lab/$c.npy ]; then python3 -I $S/tf2tools/rget.py $S/tf2/data Dataset112_ToothFairy2/labelsTr/$c.mha Dataset112_ToothFairy2/imagesTr/${c}_0000.mha > /dev/null 2>> $S/tf2/pipe.err && python3 -I $S/tf2tools/conv.py $c >> $S/tf2/pipe.conv.log 2>> $S/tf2/pipe.err || { echo "$c fetch-or-convert" >> $S/tf2/pipe.fail; return; }; fi
  (cd $S/tools && timeout 170 node cap.js $c >> $S/tf2/pipe.cap.log 2>&1) && python3 -I $S/tf2tools/post.py $c >> $S/tf2/pipe.log 2>> $S/tf2/pipe.err || { echo "$c capture" >> $S/tf2/pipe.fail; mkdir -p $S/tf2/failed; touch $S/tf2/failed/$c; }
  n=$(echo $c | grep -o '[0-9]*$' | sed 's/^0*//'); if [ $((n % 5)) -ne 0 ]; then rm -rf $S/tf2/dicom/$c; fi; rm -f $S/tf2/lab/$c.jaw.npy; }
export -f one; export S
echo $$ > $S/tf2/pipe.pid; exec xargs -P ${PAR:-3} -I{} bash -c 'one {}' < ${ORDER:-$S/tf2/order.txt}
echo "pass finished $(date +%H:%M)" >> $S/tf2/pipe.log
