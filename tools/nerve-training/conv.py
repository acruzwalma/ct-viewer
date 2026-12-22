# One ToothFairy2 case: the scan as a folder of DICOM slices the viewer can open, and its two canals as a small array.
import sys, os, zlib, numpy as np, pydicom
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian, generate_uid
S = '/tmp/claude-0/s/353964238383/scratchpad/tf2/'
def mha(path):
    f = open(path, 'rb'); h = {}
    while True:
        k, v = [x.strip() for x in f.readline().decode('latin1').split('=', 1)]; h[k] = v
        if k == 'ElementDataFile': break
    raw = f.read()
    if h.get('CompressedData', 'False') == 'True': raw = zlib.decompress(raw)
    dt = {'MET_SHORT': '<i2', 'MET_USHORT': '<u2', 'MET_UCHAR': 'u1', 'MET_INT': '<i4', 'MET_FLOAT': '<f4', 'MET_DOUBLE': '<f8'}[h['ElementType']]
    dims = list(map(int, h['DimSize'].split())); return h, np.frombuffer(raw, dt).reshape(dims[::-1])
for case in sys.argv[1:]:
    h, a = mha(f'{S}data/{case}_0000.mha'); sp = list(map(float, h['ElementSpacing'].split()))
    lo, hi = float(a.min()), float(a.max()); a = np.clip(np.rint(a), -2000, 30000).astype(np.int16)
    _, l = mha(f'{S}data/{case}.mha'); assert l.shape == a.shape
    a = a[::-1].copy(); l = l[::-1].copy()  # the set stores the head top slice first; the viewer wants the lowest first
    os.makedirs(f'{S}lab', exist_ok=True); np.save(f'{S}lab/{case}.npy', np.where((l == 3) | (l == 4), l, 0).astype(np.uint8)); np.save(f'{S}lab/{case}.jaw.npy', np.packbits(l == 1))
    out = f'{S}dicom/{case}'; os.makedirs(out, exist_ok=True); study, series = generate_uid(), generate_uid()
    for k in range(a.shape[0]):
        m = FileMetaDataset(); m.MediaStorageSOPClassUID = '1.2.840.10008.5.1.4.1.1.2'; m.MediaStorageSOPInstanceUID = generate_uid(); m.TransferSyntaxUID = ExplicitVRLittleEndian
        d = FileDataset(None, {}, file_meta=m, preamble=b'\0' * 128)
        d.SOPClassUID = m.MediaStorageSOPClassUID; d.SOPInstanceUID = m.MediaStorageSOPInstanceUID; d.StudyInstanceUID = study; d.SeriesInstanceUID = series
        d.Modality = 'CT'; d.PatientName = case; d.PatientID = case; d.InstanceNumber = k + 1
        d.ImagePositionPatient = [0, 0, k * sp[2]]; d.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]; d.PixelSpacing = [sp[1], sp[0]]; d.SliceThickness = sp[2]
        d.Rows, d.Columns = a.shape[1], a.shape[2]; d.SamplesPerPixel = 1; d.PhotometricInterpretation = 'MONOCHROME2'; d.BitsAllocated = 16; d.BitsStored = 16; d.HighBit = 15; d.PixelRepresentation = 1
        d.RescaleIntercept = 0; d.RescaleSlope = 1; d.PixelData = a[k].tobytes(); d.save_as(f'{out}/{k + 1:04d}.dcm', enforce_file_format=True) if hasattr(d, 'save_as') else None
    for p in (f'{S}data/{case}_0000.mha', f'{S}data/{case}.mha'): os.remove(p)
    print(case, a.shape, 'spacing', sp, 'values', lo, hi, 'canal voxels', int((l == 3).sum()), int((l == 4).sum()), flush=True)
