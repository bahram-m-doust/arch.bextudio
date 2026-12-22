# -*- coding: utf-8 -*-
"""
One district of a brand city, built headless. First run: the "Taste District" of one brand.

Run:
  blender --background --python build_district.py -- --scene scene.taste-district.json --out OUT_DIR \
      [--res 1600x900] [--samples 320] [--views top,eye,landmark] [--tag r0] \
      [--no-render] [--no-export]

The brand identity is data, not code: colours, pattern tile, names, light and
cameras come from the scene description (a JSON file). The street layout, the
four building types and the landmark geometry are fixed in this script.
Units are metres, Z is up. Site is 150 x 150 m centred on the origin.
No logos and no lettering are created anywhere.
"""
import bpy
import bmesh
import sys
import os
import math
import time
import json
import random
import resource
import struct
import argparse
from mathutils import Vector, Matrix, noise

T_START = time.time()
PI = math.pi
TAU = 2.0 * math.pi


# --------------------------------------------------------------------------
# arguments
# --------------------------------------------------------------------------
def parse_args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    here = os.path.dirname(os.path.abspath(__file__))
    p = argparse.ArgumentParser()
    p.add_argument("--out", default=os.path.join(here, "out"))
    p.add_argument("--scene", default=os.path.join(here, "scene.taste-district.json"))
    p.add_argument("--res", default="1600x900")
    p.add_argument("--samples", type=int, default=320)
    p.add_argument("--noise", type=float, default=0.02)
    p.add_argument("--views", default="top,eye,landmark")
    p.add_argument("--tag", default="")
    p.add_argument("--exposure", type=float, default=0.0)
    p.add_argument("--no-render", action="store_true")
    p.add_argument("--no-export", action="store_true")
    return p.parse_args(argv)


ARGS = parse_args()
os.makedirs(ARGS.out, exist_ok=True)

LIGHTS = {  # closed list: sun azimuth (from +X, counter-clockwise) and elevation, degrees
    "morning": (315.0, 30.0),
    "noon": (270.0, 62.0),
    "afternoon": (215.0, 42.0),
}


def load_description(path):
    """Read and validate the scene description. Anything outside the contract stops the build."""
    with open(path, encoding="utf-8") as f:
        d = json.load(f)
    err = []
    cols = d.get("brand", {}).get("colors", [])
    if not (3 <= len(cols) <= 6):
        err.append("brand.colors needs 3 to 6 colours")
    for c in cols:
        h = str(c).lstrip("#")
        if len(h) != 6 or any(ch not in "0123456789abcdefABCDEF" for ch in h):
            err.append("bad colour: %r" % c)
    pat = d.get("brand", {}).get("pattern") or {}
    if pat:
        rp = pat.get("repeat_m", 0)
        if not (1.0 <= rp <= 20.0):
            err.append("brand.pattern.repeat_m must be 1 to 20")
        ap = pat.get("asset", "")
        if os.path.isabs(ap) or ".." in ap.replace("\\", "/").split("/"):
            err.append("brand.pattern.asset must be a relative path inside the scene folder")
    if d.get("brand", {}).get("marks"):
        err.append("brand.marks is not supported here: no logo and no lettering is built")
    if d.get("district", {}).get("size_m") != [150, 150]:
        err.append("district.size_m: this script builds the 150 x 150 m layout only")
    if d.get("landmark", {}).get("kind") != "discovery_table":
        err.append("landmark.kind: only discovery_table is built")
    if d.get("light", {}).get("time_of_day") not in LIGHTS:
        err.append("light.time_of_day must be one of %s" % sorted(LIGHTS))
    for key in ("top", "eye", "landmark"):
        cam = d.get("cameras", {}).get(key, {})
        ok = all(isinstance(cam.get(k), list) and len(cam[k]) == 3 for k in ("location", "target"))
        if not ok or not (10.0 <= float(cam.get("lens_mm", 0)) <= 120.0):
            err.append("cameras.%s needs location, target and lens_mm (10 to 120)" % key)
    if err:
        raise SystemExit("scene description rejected:\n  " + "\n  ".join(err))
    return d


DESC = load_description(ARGS.scene)
SEED = int(DESC.get("seed", 1))
random.seed(SEED)


def rss_mb():
    # peak resident memory of this process so far (Linux reports kilobytes)
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0, 1)


# --------------------------------------------------------------------------
# scene reset
# --------------------------------------------------------------------------
bpy.ops.wm.read_factory_settings(use_empty=True)
SC = bpy.context.scene
SC.unit_settings.system = "METRIC"
SC.unit_settings.scale_length = 1.0


def new_coll(name, parent=None):
    c = bpy.data.collections.new(name)
    (parent or SC.collection).children.link(c)
    return c


C_DISTRICT = new_coll("TasteDistrict")
C_GROUND = new_coll("Ground", C_DISTRICT)
C_BUILD = new_coll("Buildings", C_DISTRICT)
C_LAND = new_coll("Landmark_DiscoveryTable", C_DISTRICT)
C_TREES = new_coll("Trees", C_DISTRICT)
C_FURN = new_coll("UrbanFurniture", C_DISTRICT)
C_RENDER = new_coll("RenderOnly")


# --------------------------------------------------------------------------
# materials
# --------------------------------------------------------------------------
def s2l(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hexc(h):
    h = h.lstrip("#")
    return tuple(s2l(int(h[i:i + 2], 16) / 255.0) for i in (0, 2, 4)) + (1.0,)


M = {}


def mat(key, hexcol, rough=0.5, metal=0.0, emit=0.0, trans=0.0, ior=1.45, bump=None):
    m = bpy.data.materials.new(key)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    col = hexc(hexcol)
    b.inputs["Base Color"].default_value = col
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit > 0.0:
        b.inputs["Emission Color"].default_value = col
        b.inputs["Emission Strength"].default_value = emit
    if trans > 0.0:
        b.inputs["Transmission Weight"].default_value = trans
        b.inputs["IOR"].default_value = ior
    if bump:
        # render-only surface relief; the colour stays a plain value so the GLB keeps it
        kind, scale, strength = bump
        tc = nt.nodes.new("ShaderNodeTexCoord")
        bp = nt.nodes.new("ShaderNodeBump")
        bp.inputs["Strength"].default_value = strength
        bp.inputs["Distance"].default_value = 0.02
        if kind == "brick":
            tx = nt.nodes.new("ShaderNodeTexBrick")
            tx.inputs["Scale"].default_value = 1.0
            tx.inputs["Mortar Size"].default_value = 0.012
            tx.inputs["Brick Width"].default_value = scale
            tx.inputs["Row Height"].default_value = scale * 0.5
            tx.inputs["Color1"].default_value = (1, 1, 1, 1)
            tx.inputs["Color2"].default_value = (0.93, 0.93, 0.93, 1)
            tx.inputs["Mortar"].default_value = (0, 0, 0, 1)
            nt.links.new(tc.outputs["Object"], tx.inputs["Vector"])
            nt.links.new(tx.outputs["Color"], bp.inputs["Height"])
        else:
            tx = nt.nodes.new("ShaderNodeTexNoise")
            tx.inputs["Scale"].default_value = scale
            tx.inputs["Detail"].default_value = 4.0
            nt.links.new(tc.outputs["Object"], tx.inputs["Vector"])
            nt.links.new(tx.outputs["Fac"], bp.inputs["Height"])
        nt.links.new(bp.outputs["Normal"], b.inputs["Normal"])
    m.diffuse_color = col
    M[key] = m
    return m


# neutral base (about four fifths of what the eye reads)
mat("asphalt", "#3B3C40", 0.92, bump=("noise", 40.0, 0.25))
mat("shared_paver", "#8E8F92", 0.85, bump=("brick", 0.40, 0.5))
mat("sidewalk", "#BCB9B3", 0.85, bump=("brick", 0.60, 0.45))
mat("plaza_paver", "#CDC9C1", 0.80, bump=("brick", 0.90, 0.45))
mat("terrazzo", "#EAE7E0", 0.35)
mat("marking", "#F1F1EE", 0.7)
mat("composite_white", "#E6E4DF", 0.45)
mat("mineral_gray", "#A6A5A1", 0.75, bump=("noise", 6.0, 0.08))
mat("metal_dark", "#2A2C30", 0.35, 0.9)
mat("metal_alu", "#B8BBBF", 0.30, 1.0)
mat("brass", "#C9A45A", 0.30, 1.0)
mat("glass_facade", "#6C8592", 0.05, 0.95)
mat("glass_clear", "#F2FAFB", 0.0, 0.0, trans=1.0)
mat("roof", "#D7D7D3", 0.8)
mat("deck", "#B7A68E", 0.7)
mat("pv", "#16233A", 0.2, 0.6)
mat("lawn", "#73865C", 1.0, bump=("noise", 60.0, 0.3))
mat("foliage_a", "#476B38", 1.0, bump=("noise", 5.0, 0.7))
mat("foliage_b", "#557A41", 1.0, bump=("noise", 5.0, 0.7))
mat("foliage_c", "#3E6338", 1.0, bump=("noise", 5.0, 0.7))
mat("trunk", "#5B4B3D", 0.9)
mat("light_warm", "#FFE3B0", 0.4, emit=1.6)
for _k in ("foliage_a", "foliage_b", "foliage_c", "lawn"):
    M[_k].node_tree.nodes["Principled BSDF"].inputs["Specular IOR Level"].default_value = 0.15
mat("context", "#B9B8B4", 0.95)
# brand hues (the remaining fifth): glazed ceramic / moulded composite, from the description
HUES = [mat("hue%d" % i, c, 0.32) for i, c in enumerate(DESC["brand"]["colors"])]


def H(i):
    return HUES[i % len(HUES)]
# placeholders replaced per object, so instances share one mesh but differ in hue
mat("ACCENT_1", DESC["brand"]["colors"][0], 0.32)
mat("ACCENT_2", DESC["brand"]["colors"][1], 0.32)

PATTERN = DESC["brand"].get("pattern") or {}
TILE_M = float(PATTERN.get("repeat_m", 4.8))  # one pattern repeat in metres
TILE_PATH = os.path.join(os.path.dirname(os.path.abspath(ARGS.scene)), PATTERN["asset"]) if PATTERN.get("asset") else ""


def tile_material():
    m = bpy.data.materials.new("memphis_ceramic")
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Roughness"].default_value = 0.25
    if TILE_PATH and os.path.exists(TILE_PATH):
        img = bpy.data.images.load(TILE_PATH)
        img.pack()
        tx = nt.nodes.new("ShaderNodeTexImage")
        tx.image = img
        tx.extension = "REPEAT"
        nt.links.new(tx.outputs["Color"], b.inputs["Base Color"])
    else:
        # no pattern asset: the pattern surfaces fall back to the first brand colour
        b.inputs["Base Color"].default_value = hexc(DESC["brand"]["colors"][0])
    M["tile"] = m
    return m


tile_material()


# --------------------------------------------------------------------------
# mesh builder
# --------------------------------------------------------------------------
class MB:
    def __init__(self, name, uv_origin=(0.0, 0.0, 0.0)):
        self.name = name
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new("UVMap")
        self.mats = []
        self.uv_origin = uv_origin

    def mi(self, m):
        if isinstance(m, str):
            m = M[m]
        if m not in self.mats:
            self.mats.append(m)
        return self.mats.index(m)

    def v(self, p, mx=None):
        p = Vector(p)
        return self.bm.verts.new(mx @ p if mx else p)

    def face(self, vs, m, smooth=False):
        f = self.bm.faces.new(vs)
        f.material_index = self.mi(m)
        f.smooth = smooth
        return f

    def box(self, x0, y0, z0, x1, y1, z1, m, mx=None):
        pts = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0),
               (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
        v = [self.v(p, mx) for p in pts]
        for idx in ((3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
            self.face([v[i] for i in idx], m)

    def prism(self, pts, z0, z1, m, mx=None, smooth=False):
        bot = [self.v((x, y, z0), mx) for x, y in pts]
        top = [self.v((x, y, z1), mx) for x, y in pts]
        self.face(list(reversed(bot)), m)
        self.face(top, m)
        n = len(pts)
        for i in range(n):
            j = (i + 1) % n
            self.face([bot[i], bot[j], top[j], top[i]], m, smooth)

    def cyl(self, cx, cy, z0, z1, r, m, seg=16, mx=None):
        pts = [(cx + r * math.cos(TAU * i / seg), cy + r * math.sin(TAU * i / seg)) for i in range(seg)]
        self.prism(pts, z0, z1, m, mx, smooth=True)

    def pie(self, cx, cy, r, z0, z1, m, a0, a1, seg=24, mx=None):
        pts = [(cx, cy)] + [(cx + r * math.cos(a0 + (a1 - a0) * i / seg),
                             cy + r * math.sin(a0 + (a1 - a0) * i / seg)) for i in range(seg + 1)]
        self.prism(pts, z0, z1, m, mx)

    def ring(self, cx, cy, r0, r1, z0, z1, m, a0=0.0, a1=TAU, seg=48):
        full = abs((a1 - a0) - TAU) < 1e-6
        n = seg if full else seg + 1
        cols = []
        for i in range(n):
            a = a0 + (a1 - a0) * i / seg
            c, s = math.cos(a), math.sin(a)
            cols.append([self.v((cx + r0 * c, cy + r0 * s, z0)), self.v((cx + r1 * c, cy + r1 * s, z0)),
                         self.v((cx + r1 * c, cy + r1 * s, z1)), self.v((cx + r0 * c, cy + r0 * s, z1))])
        for i in range(seg):
            a = cols[i]
            b = cols[(i + 1) % n]
            self.face([a[3], a[2], b[2], b[3]], m)            # top
            self.face([b[0], b[1], a[1], a[0]], m)            # bottom
            self.face([a[1], b[1], b[2], a[2]], m, True)      # outer
            self.face([a[0], a[3], b[3], b[0]], m, True)      # inner
        if not full:
            a = cols[0]
            b = cols[-1]
            self.face([a[0], a[1], a[2], a[3]], m)
            self.face([b[3], b[2], b[1], b[0]], m)

    def frustum(self, p0, p1, r0, r1, m, seg=12):
        p0 = Vector(p0)
        p1 = Vector(p1)
        ax = (p1 - p0).normalized()
        up = Vector((0, 0, 1)) if abs(ax.z) < 0.99 else Vector((1, 0, 0))
        u = ax.cross(up).normalized()
        w = ax.cross(u)

        def loop(p, r):
            if r <= 1e-6:
                return None
            return [self.v(p + r * (math.cos(TAU * i / seg) * u + math.sin(TAU * i / seg) * w)) for i in range(seg)]

        b = loop(p0, r0)
        t = loop(p1, r1)
        if b is None:
            apex = self.v(p0)
            for i in range(seg):
                self.face([apex, t[(i + 1) % seg], t[i]], m, True)
            self.face(t, m)
        elif t is None:
            apex = self.v(p1)
            for i in range(seg):
                self.face([b[i], b[(i + 1) % seg], apex], m, True)
            self.face(list(reversed(b)), m)
        else:
            for i in range(seg):
                j = (i + 1) % seg
                self.face([b[i], b[j], t[j], t[i]], m, True)
            self.face(list(reversed(b)), m)
            self.face(t, m)

    def tube(self, p0, p1, r, m, seg=10):
        self.frustum(p0, p1, r, r, m, seg)

    def sphere(self, c, r, m, seg=16, scale=(1, 1, 1)):
        mx = Matrix.Translation(Vector(c)) @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        res = bmesh.ops.create_uvsphere(self.bm, u_segments=seg, v_segments=max(4, seg // 2), radius=r, matrix=mx)
        idx = self.mi(m)
        for f in {f for vv in res["verts"] for f in vv.link_faces}:
            f.material_index = idx
            f.smooth = True

    def ico(self, c, r, m, sub=3, scale=(1, 1, 1), jitter=0.0, seed=0.0):
        mx = Matrix.Translation(Vector(c)) @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
        res = bmesh.ops.create_icosphere(self.bm, subdivisions=sub, radius=r, matrix=mx)
        idx = self.mi(m)
        cv = Vector(c)
        for vv in res["verts"]:
            if jitter > 0.0:
                d = (vv.co - cv)
                off = Vector((seed, seed * 0.7, seed * 1.3))
                n = noise.noise(vv.co * 0.9 + off) + 0.4 * noise.noise(vv.co * 2.6 + off)
                vv.co = cv + d * (1.0 + jitter * n)
        for f in {f for vv in res["verts"] for f in vv.link_faces}:
            f.material_index = idx
            f.smooth = True

    def dome(self, c, R, m, phi_max=PI / 2, seg=24, rings=6, close=True, sz=1.0):
        cx, cy, cz = c
        apex = self.v((cx, cy, cz + R * sz))
        prev = None
        for j in range(1, rings + 1):
            phi = phi_max * j / rings
            rr = R * math.sin(phi)
            z = cz + R * math.cos(phi) * sz
            cur = [self.v((cx + rr * math.cos(TAU * i / seg), cy + rr * math.sin(TAU * i / seg), z)) for i in range(seg)]
            for i in range(seg):
                k = (i + 1) % seg
                if prev is None:
                    self.face([apex, cur[i], cur[k]], m, True)
                else:
                    self.face([prev[i], cur[i], cur[k], prev[k]], m, True)
            prev = cur
        if close:
            self.face(list(reversed(prev)), m)

    def torus(self, R, r, m, mx=None, seg=32, tseg=8):
        g = []
        for i in range(seg):
            a = TAU * i / seg
            row = []
            for j in range(tseg):
                b = TAU * j / tseg
                row.append(self.v(((R + r * math.cos(b)) * math.cos(a), (R + r * math.cos(b)) * math.sin(a), r * math.sin(b)), mx))
            g.append(row)
        for i in range(seg):
            for j in range(tseg):
                i2 = (i + 1) % seg
                j2 = (j + 1) % tseg
                self.face([g[i][j], g[i2][j], g[i2][j2], g[i][j2]], m, True)

    def finish(self):
        bm = self.bm
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        bm.normal_update()
        ox, oy, oz = self.uv_origin
        tile_idx = self.mats.index(M["tile"]) if M["tile"] in self.mats else -1
        if tile_idx >= 0:
            for f in bm.faces:
                if f.material_index != tile_idx:
                    continue
                n = f.normal
                for lp in f.loops:
                    co = lp.vert.co
                    if abs(n.z) > 0.5:
                        uv = ((co.x - ox) / TILE_M, (co.y - oy) / TILE_M)
                    elif abs(n.y) >= abs(n.x):
                        uv = ((co.x - ox) / TILE_M, (co.z - oz) / TILE_M)
                    else:
                        uv = ((co.y - oy) / TILE_M, (co.z - oz) / TILE_M)
                    lp[self.uv].uv = uv
        me = bpy.data.meshes.new(self.name)
        bm.to_mesh(me)
        bm.free()
        for m in self.mats:
            me.materials.append(m)
        me.use_auto_smooth = True
        me.auto_smooth_angle = math.radians(35.0)
        return me


OBJ_META = {}   # object name -> dict(kind, x, y, r, base)


def inst(me, name, coll, x=0.0, y=0.0, z=0.0, rot=0.0, scale=1.0, accents=None, shadow=True):
    ob = bpy.data.objects.new(name, me)
    ob.location = (x, y, z)
    ob.rotation_euler = (0.0, 0.0, rot)
    ob.scale = (scale, scale, scale)
    coll.objects.link(ob)
    if accents:
        for slot in ob.material_slots:
            key = slot.material.name if slot.material else ""
            if key in accents:
                slot.link = "OBJECT"
                slot.material = accents[key]
    if not shadow:
        ob.visible_shadow = False
    return ob


# --------------------------------------------------------------------------
# site geometry (all values in metres)
# --------------------------------------------------------------------------
SITE = 75.0          # half size of the site
PLAZA = 27.0         # half size of the square
RING_OUT = 34.0      # outer edge of the shared street around the square
ST_HALF = 3.5        # half carriageway width of the four streets
KERB = 0.15
RING_Z = 0.02
ZL = KERB + 0.02     # top of the terrazzo field under the landmark


def ground_z(x, y):
    ax, ay = abs(x), abs(y)
    if ax <= PLAZA and ay <= PLAZA:
        return KERB
    if max(ax, ay) < RING_OUT:
        return RING_Z
    if ax < ST_HALF or ay < ST_HALF:
        return 0.0
    return KERB


def rotq(k, x, y):
    for _ in range(k % 4):
        x, y = -y, x
    return x, y


def build_ground():
    g = MB("Ground", uv_origin=(-2.4, -24.0, 0.0))
    # carriageway base
    g.box(-SITE, -SITE, -0.4, SITE, SITE, 0.0, "asphalt")
    # the square
    g.box(-PLAZA, -PLAZA, 0.0, PLAZA, PLAZA, KERB, "plaza_paver")
    # shared street ring (pedestrian priority surface)
    g.box(-RING_OUT, PLAZA, 0.0, RING_OUT, RING_OUT, RING_Z, "shared_paver")
    g.box(-RING_OUT, -RING_OUT, 0.0, RING_OUT, -PLAZA, RING_Z, "shared_paver")
    g.box(PLAZA, -PLAZA, 0.0, RING_OUT, PLAZA, RING_Z, "shared_paver")
    g.box(-RING_OUT, -PLAZA, 0.0, -PLAZA, PLAZA, RING_Z, "shared_paver")
    for k in range(4):
        def bx(x0, y0, z0, x1, y1, z1, m):
            ax, ay = rotq(k, x0, y0)
            bx_, by_ = rotq(k, x1, y1)
            g.box(min(ax, bx_), min(ay, by_), z0, max(ax, bx_), max(ay, by_), z1, m)
        # raised block (pavement and plots) of one quadrant
        bx(ST_HALF, RING_OUT, 0.0, SITE, SITE, KERB, "sidewalk")
        bx(RING_OUT, ST_HALF, 0.0, SITE, RING_OUT, KERB, "sidewalk")
        # planted yards behind the buildings
        bx(10.0, 59.5, KERB, 33.0, 73.0, KERB + 0.18, "lawn")
        bx(59.5, 10.0, KERB, 73.0, 33.0, KERB + 0.18, "lawn")
        bx(40.0, 65.5, KERB, 73.0, 73.0, KERB + 0.18, "lawn")
        bx(65.5, 40.0, KERB, 73.0, 65.5, KERB + 0.18, "lawn")
        # street north of the square: crossing and centre dashes
        for i in range(7):
            x0 = -3.25 + i * 1.0
            bx(x0, 35.0, 0.0, x0 + 0.5, 38.0, 0.012, "marking")
        for y0 in (40.5, 48.0, 55.5, 63.0, 70.5):
            bx(-0.08, y0, 0.0, 0.08, y0 + 3.0, 0.012, "marking")
        # quarter-circle ceramic field in each corner of the square (one hue per corner)
        cx, cy = rotq(k, PLAZA, PLAZA)
        a0 = PI + k * PI / 2
        g.pie(cx, cy, 9.0, KERB, KERB + 0.012, H(k), a0, a0 + PI / 2, seg=32)
    # terrazzo field and brass ring under the landmark
    g.cyl(0.0, 0.0, KERB, ZL, 13.0, "terrazzo", seg=96)
    g.ring(0.0, 0.0, 9.55, 9.70, ZL, ZL + 0.004, "brass", seg=96)
    # ceramic pattern carpet leading to the landmark (one repeat wide, 9 cells long)
    g.box(-2.4, -24.0, KERB, 2.4, -13.2, KERB + 0.014, "tile")
    ob = inst(g.finish(), "Ground", C_GROUND)
    # neutral surround, render only (kept out of the GLB and of the triangle count)
    c = MB("ContextGround")
    c.box(-600, -600, -0.45, 600, 600, -0.05, "context")
    inst(c.finish(), "ContextGround", C_RENDER)
    return ob


# --------------------------------------------------------------------------
# building types (origin at footprint centre, base at z = 0, front faces -Y)
# --------------------------------------------------------------------------
def roof_pv(b, x0, y0, z, cols, rows):
    for r in range(rows):
        for c in range(cols):
            mx = Matrix.Translation((x0 + c * 2.0, y0 + r * 2.2, z)) @ Matrix.Rotation(math.radians(-12.0), 4, "X")
            b.box(-0.9, -0.55, 0.0, 0.9, 0.55, 0.05, "pv", mx)
            b.box(-0.85, 0.35, -0.45, -0.79, 0.41, 0.0, "metal_alu", mx)
            b.box(0.79, 0.35, -0.45, 0.85, 0.41, 0.0, "metal_alu", mx)


def parapet(b, hx, hy, z, h, t, m):
    b.box(-hx, -hy, z, hx, -hy + t, z + h, m)
    b.box(-hx, hy - t, z, hx, hy, z + h, m)
    b.box(-hx, -hy + t, z, -hx + t, hy - t, z + h, m)
    b.box(hx - t, -hy + t, z, hx, hy - t, z + h, m)


def type_a():
    """Strip-window slab between two mineral gables; ceramic pattern wall at street level."""
    b = MB("Bld_A_StripSlab", uv_origin=(-11.4, 0.0, 0.0))
    G, F, N = 4.5, 3.5, 5
    H = G + F * N
    b.box(-12.0, -9.0, 0.0, -11.4, 9.0, H, "mineral_gray")
    b.box(11.4, -9.0, 0.0, 12.0, 9.0, H, "mineral_gray")
    b.box(-11.4, -8.2, 0.0, 11.4, 8.4, 3.6, "glass_facade")
    b.box(-11.4, -9.0, 3.6, 11.4, 9.0, G, "composite_white")
    for i in range(N):
        z = G + i * F
        b.box(-11.4, -8.6, z, 11.4, 8.6, z + 2.6, "glass_facade")
        b.box(-11.4, -9.0, z + 2.6, 11.4, 9.0, z + F, "composite_white")
        for j in range(9):
            x = -9.6 + j * 2.4
            b.box(x - 0.03, -8.72, z, x + 0.03, -8.6, z + 2.6, "metal_alu")
            b.box(x - 0.03, 8.6, z, x + 0.03, 8.72, z + 2.6, "metal_alu")
    # ceramic inlay wall, 9.6 m x 3.6 m (two repeats wide, three cells high)
    b.box(-11.4, -9.0, 0.0, -1.8, -8.7, 3.6, "tile")
    for x in (0.6, 5.4, 10.2):
        b.cyl(x, -8.7, 0.0, 3.6, 0.2, "composite_white", seg=12)
    b.box(2.0, -8.5, 0.0, 4.0, -8.2, 2.7, "metal_dark")
    # roof
    parapet(b, 12.0, 9.0, H, 0.7, 0.3, "composite_white")
    b.box(-10.8, -7.8, H, -1.6, 7.8, H + 0.22, "lawn")
    roof_pv(b, 1.4, -6.4, H + 0.55, 5, 3)
    b.box(1.5, 2.6, H, 9.5, 7.2, H + 1.7, "metal_dark")
    return b.finish(), H


def type_c():
    """Low pavilion with a fin screen, an arcade and a moulded colour portal."""
    b = MB("Bld_C_FinPavilion")
    H = 12.0
    b.box(-10.5, -6.5, 0.0, 10.5, 8.4, 4.5, "glass_facade")
    for x in (-10.5, -6.5, 6.5, 10.5):
        b.cyl(x, -8.4, 0.0, 4.5, 0.18, "composite_white", seg=12)
    b.box(-12.0, -9.0, 4.5, 12.0, 9.0, 4.8, "composite_white")
    b.box(-11.6, -8.6, 4.8, 11.6, 8.6, 11.7, "glass_facade")
    b.box(-12.0, -9.0, 8.2, 12.0, 9.0, 8.45, "composite_white")
    b.box(-12.0, -9.0, 11.7, 12.0, 9.0, H, "composite_white")
    for j in range(20):
        x = -11.4 + j * 1.2
        b.box(x - 0.04, -9.0, 4.8, x + 0.04, -8.6, 11.7, "composite_white")
        b.box(x - 0.04, 8.6, 4.8, x + 0.04, 9.0, 11.7, "composite_white")
    for j in range(14):
        y = -7.8 + j * 1.2
        b.box(-12.0, y - 0.04, 4.8, -11.6, y + 0.04, 11.7, "composite_white")
        b.box(11.6, y - 0.04, 4.8, 12.0, y + 0.04, 11.7, "composite_white")
    # moulded portal in one hue (set per building)
    b.box(-2.5, -9.0, 0.0, -2.1, -6.5, 4.2, "ACCENT_1")
    b.box(2.1, -9.0, 0.0, 2.5, -6.5, 4.2, "ACCENT_1")
    b.box(-2.1, -9.0, 3.8, 2.1, -6.5, 4.2, "ACCENT_1")
    # roof garden with pergola
    parapet(b, 12.0, 9.0, H, 0.5, 0.3, "composite_white")
    b.box(-10.8, -7.8, H, 2.6, 7.8, H + 0.22, "lawn")
    b.box(3.6, -7.4, H, 11.0, 7.4, H + 0.06, "deck")
    for px in (4.4, 10.2):
        for py in (-6.2, 6.2):
            b.box(px - 0.06, py - 0.06, H + 0.06, px + 0.06, py + 0.06, H + 2.7, "metal_dark")
    b.box(4.3, -6.3, H + 2.7, 10.3, -6.1, H + 2.85, "metal_dark")
    b.box(4.3, 6.1, H + 2.7, 10.3, 6.3, H + 2.85, "metal_dark")
    for j in range(9):
        x = 4.5 + j * 0.7
        b.box(x - 0.04, -6.3, H + 2.85, x + 0.04, 6.3, H + 2.95, "metal_alu")
    return b.finish(), H


def type_b():
    """Podium and slender fin tower; portal lining in one hue."""
    b = MB("Bld_B_Tower")
    b.box(-11.5, -11.5, 0.0, 11.5, 11.5, 4.4, "glass_facade")
    b.box(-12.0, -12.0, 4.4, 12.0, 12.0, 5.9, "mineral_gray")
    b.box(-11.8, -11.8, 5.9, 11.8, 11.8, 8.0, "glass_facade")
    b.box(-12.0, -12.0, 8.0, 12.0, 12.0, 9.0, "mineral_gray")
    b.box(-3.7, -12.5, 0.0, -3.3, -11.5, 4.4, "ACCENT_1")
    b.box(3.3, -12.5, 0.0, 3.7, -11.5, 4.4, "ACCENT_1")
    b.box(-3.3, -12.5, 4.0, 3.3, -11.5, 4.4, "ACCENT_1")
    # terrace on the podium
    parapet(b, 12.0, 12.0, 9.0, 0.9, 0.25, "mineral_gray")
    b.box(-11.3, 9.8, 9.0, 11.3, 11.3, 9.25, "lawn")
    b.box(-11.3, -11.3, 9.0, 11.3, -9.8, 9.25, "lawn")
    b.box(-11.3, -9.8, 9.0, -9.8, 9.8, 9.25, "lawn")
    b.box(9.8, -9.8, 9.0, 11.3, 9.8, 9.25, "lawn")
    N, F = 8, 3.5
    top = 9.0 + N * F
    for i in range(N):
        z = 9.0 + i * F
        b.box(-8.7, -8.7, z, 8.7, 8.7, z + 3.1, "glass_facade")
        b.box(-9.0, -9.0, z + 3.1, 9.0, 9.0, z + F, "composite_white")
    for j in range(11):
        t = -7.5 + j * 1.5
        b.box(t - 0.05, -9.25, 9.0, t + 0.05, -8.7, top + 0.6, "composite_white")
        b.box(t - 0.05, 8.7, 9.0, t + 0.05, 9.25, top + 0.6, "composite_white")
        b.box(-9.25, t - 0.05, 9.0, -8.7, t + 0.05, top + 0.6, "composite_white")
        b.box(8.7, t - 0.05, 9.0, 9.25, t + 0.05, top + 0.6, "composite_white")
    parapet(b, 9.0, 9.0, top, 1.4, 0.3, "composite_white")
    b.box(-4.5, -3.5, top, 4.5, 3.5, top + 1.2, "metal_dark")
    return b.finish(), top + 1.4


def type_d():
    """Deep exoskeleton grid; a stepped set of loggia panels in two hues."""
    b = MB("Bld_D_GridBlock")
    H = 18.9
    slabs = [4.2, 7.8, 11.4, 15.0, 18.6]
    b.box(-11.0, -11.0, 0.0, 11.0, 11.0, 18.6, "glass_facade")
    for zs in slabs:
        b.box(-12.0, -12.0, zs, 12.0, 12.0, zs + 0.3, "composite_white")
    xs = [-7.9, -3.95, 0.0, 3.95, 7.9]
    for sx in (-1, 1):
        for sy in (-1, 1):
            b.box(min(sx * 12.0, sx * 11.0), min(sy * 12.0, sy * 11.0), 0.0,
                  max(sx * 12.0, sx * 11.0), max(sy * 12.0, sy * 11.0), H, "composite_white")
    for t in xs:
        b.box(t - 0.15, -12.0, 0.0, t + 0.15, -11.0, H, "composite_white")
        b.box(t - 0.15, 11.0, 0.0, t + 0.15, 12.0, H, "composite_white")
        b.box(-12.0, t - 0.15, 0.0, -11.0, t + 0.15, H, "composite_white")
        b.box(11.0, t - 0.15, 0.0, 12.0, t + 0.15, H, "composite_white")
    edges = [-11.0] + xs + [11.0]

    def panel(col, floor, m):
        x0 = edges[col] + 0.15
        x1 = edges[col + 1] - 0.15
        z0 = slabs[floor - 1] + 0.3
        z1 = slabs[floor]
        b.box(x0, -11.1, z0, x1, -11.0, z1, m)

    for col, floor in ((0, 1), (1, 2), (2, 3), (3, 4)):
        panel(col, floor, "ACCENT_1")
    for col, floor in ((4, 1), (5, 2)):
        panel(col, floor, "ACCENT_2")
    b.box(-10.5, -10.5, H, 0.5, 10.5, H + 0.22, "lawn")
    roof_pv(b, 3.0, -8.5, H + 0.55, 4, 5)
    b.box(3.0, 4.5, H, 10.0, 9.5, H + 1.6, "metal_dark")
    return b.finish(), H


BUILDINGS = []  # (name, cx, cy, half_x, half_y, height)


def build_buildings():
    a, ha = type_a()
    c, hc = type_c()
    bt, hb = type_b()
    d, hd = type_d()
    n = 0
    for k in range(4):
        hue = H(k)
        hue2 = H(k + 2)
        # arm facing the square from the "north" of this quadrant: strip slab with ceramic wall
        x, y = rotq(k, 21.5, 48.5)
        inst(a, "Bld_A_%d" % k, C_BUILD, x, y, KERB, k * PI / 2)
        hx, hy = (12.0, 9.0) if k % 2 == 0 else (9.0, 12.0)
        BUILDINGS.append(("Bld_A_%d" % k, x, y, hx, hy, ha))
        # arm on the "east": fin pavilion with colour portal
        x, y = rotq(k, 48.5, 21.5)
        inst(c, "Bld_C_%d" % k, C_BUILD, x, y, KERB, k * PI / 2 - PI / 2, accents={"ACCENT_1": hue})
        hx, hy = (9.0, 12.0) if k % 2 == 0 else (12.0, 9.0)
        BUILDINGS.append(("Bld_C_%d" % k, x, y, hx, hy, hc))
        # corner: tower in two opposite quadrants, grid block in the others
        x, y = rotq(k, 51.5, 51.5)
        rot = 0.0 if y > 0 else PI
        if k % 2 == 0:
            inst(bt, "Bld_B_%d" % k, C_BUILD, x, y, KERB, rot, accents={"ACCENT_1": hue2})
            BUILDINGS.append(("Bld_B_%d" % k, x, y, 12.0, 12.5, hb))
        else:
            inst(d, "Bld_D_%d" % k, C_BUILD, x, y, KERB, rot, accents={"ACCENT_1": hue2, "ACCENT_2": H(k + 1)})
            BUILDINGS.append(("Bld_D_%d" % k, x, y, 12.0, 12.0, hd))
        n += 3
    return n


# --------------------------------------------------------------------------
# trees and urban furniture (instanced)
# --------------------------------------------------------------------------
PROPS = []  # dict(name, kind, x, y, r, crown)


def put(me, kind, coll, x, y, rot=0.0, scale=1.0, r=0.3, crown=0.0, accents=None, shadow=True):
    name = "%s_%03d" % (kind, len(PROPS))
    ob = inst(me, name, coll, x, y, ground_z(x, y), rot, scale, accents, shadow)
    PROPS.append(dict(name=name, kind=kind, x=x, y=y, r=r, crown=crown))
    return ob


def tree_mesh(name, fol, seed):
    t = MB(name)
    t.frustum((0, 0, 0), (0, 0, 3.4), 0.17, 0.12, "trunk", seg=8)
    rnd = random.Random(seed)
    t.ico((0, 0, 5.4), 1.9, fol, 3, (1.0, 1.0, 0.8), 0.22, seed)
    for i in range(3):
        a = TAU * i / 3 + rnd.uniform(-0.4, 0.4)
        rr = rnd.uniform(1.3, 1.6)
        t.ico((rr * math.cos(a), rr * math.sin(a), rnd.uniform(4.5, 5.2)), rnd.uniform(1.1, 1.35), fol, 3,
              (1.0, 1.0, 0.85), 0.24, seed + i + 1)
    for i in range(3):
        a = TAU * (i + 0.5) / 3 + rnd.uniform(-0.4, 0.4)
        rr = rnd.uniform(0.8, 1.1)
        t.ico((rr * math.cos(a), rr * math.sin(a), rnd.uniform(5.9, 6.5)), rnd.uniform(0.9, 1.1), fol, 2,
              (1.0, 1.0, 0.9), 0.24, seed + i + 7)
    return t.finish()


def furniture_meshes():
    F = {}
    # straight bench: composite seat on two moulded supports
    b = MB("Bench")
    b.box(-1.2, -0.28, 0.38, 1.2, 0.28, 0.46, "composite_white")
    b.cyl(-0.85, 0.0, 0.0, 0.38, 0.25, "ACCENT_1", seg=20)
    b.box(0.78, -0.25, 0.0, 0.92, 0.25, 0.38, "ACCENT_2")
    F["bench"] = b.finish()
    # curved bench for the corner fields (60 degree arc, radius 7.4 to 8.0 around the local origin)
    b = MB("BenchArc")
    a0, a1 = math.radians(195.0), math.radians(255.0)
    b.ring(0.0, 0.0, 7.4, 8.0, 0.0, 0.45, "composite_white", a0, a1, seg=20)
    b.ring(0.0, 0.0, 8.0, 8.12, 0.0, 0.85, "composite_white", math.radians(210.0), math.radians(240.0), seg=10)
    for a in (a0, a1):
        b.cyl(7.7 * math.cos(a), 7.7 * math.sin(a), 0.0, 0.56, 0.36, "ACCENT_1", seg=20)
    F["bench_arc"] = b.finish()
    # bollard with a moulded colour cap
    b = MB("Bollard")
    b.cyl(0.0, 0.0, 0.0, 0.72, 0.11, "metal_alu", seg=12)
    b.dome((0.0, 0.0, 0.72), 0.11, "ACCENT_1", seg=12, rings=4)
    F["bollard"] = b.finish()
    # street light, 8 m, arm towards -Y
    b = MB("StreetLight")
    b.cyl(0.0, 0.0, 0.0, 0.03, 0.2, "metal_dark", seg=12)
    b.frustum((0, 0, 0.03), (0, 0, 8.0), 0.085, 0.055, "metal_dark", seg=10)
    b.cyl(0.0, 0.0, 1.0, 1.36, 0.13, "ACCENT_1", seg=14)
    b.box(-0.045, -1.7, 7.9, 0.045, 0.06, 7.98, "metal_dark")
    b.box(-0.13, -1.75, 7.84, 0.13, -1.05, 7.9, "metal_dark")
    b.box(-0.10, -1.72, 7.825, 0.10, -1.08, 7.84, "light_warm")
    F["street_light"] = b.finish()
    # square light, 4.2 m, disc head and a double-cone collar
    b = MB("PlazaLight")
    b.cyl(0.0, 0.0, 0.0, 0.03, 0.18, "metal_dark", seg=12)
    b.cyl(0.0, 0.0, 0.03, 4.2, 0.05, "metal_dark", seg=10)
    b.frustum((0, 0, 1.0), (0, 0, 1.14), 0.10, 0.05, "ACCENT_1", seg=14)
    b.frustum((0, 0, 1.14), (0, 0, 1.28), 0.05, 0.10, "ACCENT_1", seg=14)
    b.cyl(0.0, 0.0, 4.2, 4.27, 0.38, "metal_dark", seg=20)
    b.cyl(0.0, 0.0, 4.185, 4.2, 0.32, "light_warm", seg=20)
    F["plaza_light"] = b.finish()
    # bike rack: five half hoops
    b = MB("BikeRack")
    for i in range(5):
        x = -1.6 + i * 0.8
        pts = [Vector((x, 0.42 * math.cos(PI * j / 10), 0.42 * math.sin(PI * j / 10) + 0.38)) for j in range(11)]
        b.tube((x, 0.42, 0.0), pts[0], 0.025, "ACCENT_1", 8)
        b.tube((x, -0.42, 0.0), pts[-1], 0.025, "ACCENT_1", 8)
        for j in range(10):
            b.tube(pts[j], pts[j + 1], 0.025, "ACCENT_1", 8)
    F["bike_rack"] = b.finish()
    # tree grate
    b = MB("TreeGrate")
    b.ring(0.0, 0.0, 0.3, 0.95, 0.0, 0.015, "metal_dark", seg=24)
    F["grate"] = b.finish()
    return F


def build_props():
    trees = [tree_mesh("Tree_A", "foliage_a", 3.0), tree_mesh("Tree_B", "foliage_b", 11.0), tree_mesh("Tree_C", "foliage_c", 23.0)]
    F = furniture_meshes()
    rnd = random.Random(SEED + 77)

    def tree(x, y, grate=True, smin=0.92, smax=1.12):
        s = rnd.uniform(smin, smax)
        put(trees[rnd.randrange(3)], "tree", C_TREES, x, y, rnd.uniform(0, TAU), s, r=0.3, crown=2.9 * s)
        if grate:
            inst(F["grate"], "Grate_%03d" % len(PROPS), C_FURN, x, y, ground_z(x, y))

    for k in range(4):
        hue = H(k)
        hue2 = H(k + 1)
        hue3 = H(k + 2)
        q = lambda x, y: rotq(k, x, y)
        kr = k * PI / 2
        # outer pavement of the shared street, "north" side
        for x in (-23.0, -8.0, 8.0, 23.0):
            tree(*q(x, 35.5))
        for x in (-15.5, 15.5):
            px, py = q(x, 36.2)
            put(F["bench"], "bench", C_FURN, px, py, kr, r=1.3, accents={"ACCENT_1": hue, "ACCENT_2": hue3})
        for x in (-30.5, -12.0, 12.0, 30.5):
            px, py = q(x, 34.6)
            put(F["street_light"], "street_light", C_FURN, px, py, kr, r=0.25, accents={"ACCENT_1": hue2})
        px, py = q(36.8, 36.8)
        put(F["bike_rack"], "bike_rack", C_FURN, px, py, kr + PI / 4, r=1.8, accents={"ACCENT_1": hue})
        # street running "north" from the square
        for s in (44.0, 53.0, 62.0, 71.0):
            tree(*q(5.1, s))
            tree(*q(-5.1, s))
        for s in (48.5, 66.5):
            px, py = q(4.2, s)
            put(F["street_light"], "street_light", C_FURN, px, py, kr - PI / 2, r=0.25, accents={"ACCENT_1": hue2})
            px, py = q(-4.2, s)
            put(F["street_light"], "street_light", C_FURN, px, py, kr + PI / 2, r=0.25, accents={"ACCENT_1": hue2})
        # edge of the square, "north" side
        for i in range(17):
            px, py = q(-24.0 + i * 3.0, 26.3)
            put(F["bollard"], "bollard", C_FURN, px, py, 0.0, r=0.12, accents={"ACCENT_1": hue})
        for x in (-14.0, -7.0, 7.0, 14.0):
            tree(*q(x, 21.5))
        for x in (-10.5, 10.5):
            px, py = q(x, 17.5)
            put(F["plaza_light"], "plaza_light", C_FURN, px, py, 0.0, r=0.4, accents={"ACCENT_1": hue3})
        # corner room of the square: arc bench on the colour field, one tree
        cx, cy = q(PLAZA, PLAZA)
        inst(F["bench_arc"], "BenchArc_%d" % k, C_FURN, cx, cy, KERB + 0.012, kr, accents={"ACCENT_1": hue3})
        tree(*q(23.6, 23.6))
        # yards
        for (x, y) in ((14.0, 63.5), (21.0, 68.5), (28.5, 63.0), (17.5, 70.0), (30.0, 69.5),
                       (63.5, 14.0), (68.5, 21.0), (63.0, 28.5), (70.0, 17.5), (69.5, 30.0),
                       (46.0, 69.5), (58.0, 69.0), (69.5, 69.5), (69.0, 58.0), (69.5, 46.0)):
            px, py = q(x, y)
            s = rnd.uniform(1.0, 1.3)
            put(trees[rnd.randrange(3)], "tree", C_TREES, px, py, rnd.uniform(0, TAU), s, r=0.3, crown=2.9 * s)
    return len(PROPS)


# --------------------------------------------------------------------------
# landmark: the Discovery Table ("میز کشف")
# A round canopy with a glass lens over a C-shaped public table; the entrance
# canopy is the handle, so the whole figure reads as a magnifier in plan.
# --------------------------------------------------------------------------
def build_landmark():
    L = MB("DiscoveryTable_Structure")
    top = ZL + 0.92
    # round canopy, columns, soffit light
    L.ring(0.0, 0.0, 3.4, 9.0, 4.75, 4.97, "composite_white", seg=96)
    L.ring(0.0, 0.0, 8.94, 9.06, 4.72, 5.0, "metal_alu", seg=96)
    L.ring(0.0, 0.0, 8.45, 8.6, 4.73, 4.75, "light_warm", seg=96)
    L.ring(0.0, 0.0, 3.75, 3.87, 4.73, 4.75, "light_warm", seg=64)
    for i in range(12):
        a = math.radians(15.0 + 30.0 * i)
        x, y = 8.2 * math.cos(a), 8.2 * math.sin(a)
        L.cyl(x, y, KERB, ZL + 0.02, 0.2, "metal_alu", seg=14)
        L.cyl(x, y, ZL + 0.02, 4.75, 0.08, "composite_white", seg=12)
    # lens seat ring
    L.torus(3.4, 0.1, "metal_alu", Matrix.Translation((0, 0, 4.99)), seg=64, tseg=8)
    # C-shaped table
    a0, a1 = math.radians(-55.0), math.radians(235.0)
    L.ring(0.0, 0.0, 4.6, 5.9, top - 0.08, top, "terrazzo", a0, a1, seg=72)
    L.ring(0.0, 0.0, 4.78, 5.72, top - 0.2, top - 0.08, "metal_alu", a0 + 0.02, a1 - 0.02, seg=72)
    for i in range(12):
        a = a0 + 0.06 + (a1 - a0 - 0.12) * i / 11.0
        mx = Matrix.Rotation(a, 4, "Z")
        L.box(4.8, -0.035, ZL, 5.7, 0.035, top - 0.2, "metal_alu", mx)
    # flush ceramic inlays in the table top: circle, half circle, bow-tie, quarter circle
    n_in = 20
    for i in range(n_in):
        a = a0 + 0.12 + (a1 - a0 - 0.24) * i / (n_in - 1.0)
        mx = Matrix.Rotation(a, 4, "Z") @ Matrix.Translation((5.25, 0.0, 0.0))
        hue = H(i)
        z0, z1 = top, top + 0.004
        kind = i % 4
        if kind == 0:
            L.cyl(0.0, 0.0, z0, z1, 0.26, hue, seg=24, mx=mx)
        elif kind == 1:
            L.pie(0.0, 0.0, 0.28, z0, z1, hue, -PI / 2, PI / 2, seg=16, mx=mx)
        elif kind == 2:
            L.prism([(0.0, 0.0), (0.26, -0.24), (0.26, 0.24)], z0, z1, hue, mx)
            L.prism([(0.0, 0.0), (-0.26, 0.24), (-0.26, -0.24)], z0, z1, hue, mx)
        else:
            L.pie(-0.22, -0.22, 0.46, z0, z1, hue, 0.0, PI / 2, seg=12, mx=mx)
    # centre plinth with a four-hue roundel under the lens
    L.cyl(0.0, 0.0, ZL, top, 1.3, "terrazzo", seg=48)
    for i in range(4):
        L.pie(0.0, 0.0, 1.05, top, top + 0.004, H(i), i * PI / 2 + 0.02, (i + 1) * PI / 2 - 0.02, seg=16)
    # entrance canopy = the handle (rounded end to the south)
    pts = [(2.2, -9.3), (-2.2, -9.3), (-2.2, -21.0)]
    pts += [(2.2 * math.cos(PI + PI * j / 16), -21.0 + 2.2 * math.sin(PI + PI * j / 16)) for j in range(1, 16)]
    pts += [(2.2, -21.0)]
    L.prism(pts, 3.55, 3.73, "composite_white")
    L.box(-0.05, -21.0, 3.53, 0.05, -10.0, 3.55, "light_warm")
    handle_cols = [(sx * 1.85, y) for sx in (-1, 1) for y in (-11.5, -14.7, -17.9, -21.1)]
    for (x, y) in handle_cols:
        L.cyl(x, y, KERB, 3.55, 0.07, "composite_white", seg=12)
    # sculptural seating around the canopy: four arcs with moulded colour ends
    arcs = [(20.0, 70.0), (110.0, 160.0), (172.0, 212.0), (300.0, 340.0)]
    for i, (d0, d1) in enumerate(arcs):
        b0, b1 = math.radians(d0), math.radians(d1)
        L.ring(0.0, 0.0, 10.6, 11.3, ZL, ZL + 0.45, "composite_white", b0, b1, seg=24)
        mid = 0.5 * (b0 + b1)
        L.ring(0.0, 0.0, 11.3, 11.42, ZL, ZL + 0.86, "composite_white", mid - 0.2, mid + 0.2, seg=12)
        for j, b in enumerate((b0, b1)):
            L.cyl(10.95 * math.cos(b), 10.95 * math.sin(b), ZL, ZL + 0.56, 0.4, H(i + j), seg=24)
    inst(L.finish(), "DiscoveryTable_Structure", C_LAND)

    # glass lens closing the oculus (plano-convex, 6.8 m across); casts no shadow
    G = MB("DiscoveryTable_Lens")
    a, h = 3.38, 0.55
    R = (a * a + h * h) / (2 * h)
    G.dome((0.0, 0.0, 5.0 + h - R), R, "glass_clear", phi_max=math.asin(a / R), seg=64, rings=8, close=True)
    inst(G.finish(), "DiscoveryTable_Lens", C_LAND, shadow=False)

    # moulded grip collar on each handle column: cylinder, sphere, double cone, disc
    K = MB("GripCollar")
    K.cyl(0.0, 0.0, 0.95, 1.13, 0.11, H(2), seg=20)
    K.sphere((0.0, 0.0, 1.24), 0.11, H(1), seg=20)
    K.frustum((0, 0, 1.35), (0, 0, 1.46), 0.11, 0.072, H(3), seg=20)
    K.frustum((0, 0, 1.46), (0, 0, 1.57), 0.072, 0.11, H(3), seg=20)
    K.cyl(0.0, 0.0, 1.57, 1.62, 0.13, H(0), seg=20)
    km = K.finish()
    for i, (x, y) in enumerate(handle_cols):
        inst(km, "GripCollar_%d" % i, C_LAND, x, y, KERB)

    # stools around the table
    stools = {}
    stool_mats = [("neutral", M["composite_white"])] + [("hue%d" % i, m) for i, m in enumerate(HUES)]
    for name, key in stool_mats:
        S = MB("Stool_" + name)
        S.frustum((0, 0, 0), (0, 0, 0.56), 0.15, 0.19, key, seg=20)
        S.dome((0.0, 0.0, 0.56), 0.19, key, seg=20, rings=4, sz=0.26)
        stools[name] = S.finish()
    order = []
    for i in range(len(HUES)):
        order += ["neutral", "hue%d" % ((i * 2 + 2) % len(HUES) if len(HUES) % 2 else (i + 2) % len(HUES))]
    n_st = 20
    for i in range(n_st):
        a = a0 + 0.10 + (a1 - a0 - 0.20) * i / (n_st - 1.0)
        inst(stools[order[i % len(order)]], "Stool_%02d" % i, C_LAND, 6.62 * math.cos(a), 6.62 * math.sin(a), ZL)

    # glass cloches over every second inlay
    Cm = MB("Cloche")
    Cm.cyl(0.0, 0.0, 0.004, 0.02, 0.24, "metal_alu", seg=24)
    Cm.cyl(0.0, 0.0, 0.02, 0.07, 0.09, "composite_white", seg=16)
    cm = Cm.finish()
    Cg = MB("ClocheGlass")
    Cg.dome((0.0, 0.0, 0.02), 0.22, "glass_clear", seg=24, rings=6, close=True)
    cg = Cg.finish()
    for i in range(0, n_in, 4):
        a = a0 + 0.12 + (a1 - a0 - 0.24) * i / (n_in - 1.0)
        x, y = 5.25 * math.cos(a), 5.25 * math.sin(a)
        inst(cm, "Cloche_%02d" % i, C_LAND, x, y, top)
        inst(cg, "ClocheGlass_%02d" % i, C_LAND, x, y, top, shadow=False)

    # table magnifiers on articulated arms; the grip carries the moulded colour shapes
    Mg = MB("MagnifierArm")
    tilt = math.radians(25.0)
    C = Vector((0.0, 0.0, 0.72))
    u = Vector((-math.cos(tilt), 0.0, -math.sin(tilt)))
    nrm = Vector((-math.sin(tilt), 0.0, math.cos(tilt)))
    Rr = 0.52
    Mg.cyl(0.5, 0.0, 0.0, 0.03, 0.09, "metal_alu", seg=16)
    Mg.tube((0.5, 0.0, 0.03), (0.5, 0.0, 0.80), 0.028, "metal_alu", 10)
    Mg.sphere((0.5, 0.0, 0.80), 0.045, "metal_alu", seg=12)
    Q = C - Rr * u
    Mg.tube((0.5, 0.0, 0.80), Q, 0.022, "metal_alu", 10)
    rot = nrm.to_track_quat("Z", "Y").to_matrix().to_4x4()
    mxr = Matrix.Translation(C) @ rot
    Mg.torus(Rr, 0.038, "metal_alu", mxr, seg=32, tseg=8)
    P = C + Rr * u
    Mg.tube(P, P + 0.06 * u, 0.02, "metal_alu", 8)
    Mg.tube(P + 0.06 * u, P + 0.16 * u, 0.04, H(2), 14)
    Mg.sphere(P + 0.215 * u, 0.055, H(1), seg=14)
    Mg.frustum(P + 0.27 * u, P + 0.33 * u, 0.05, 0.02, H(3), 14)
    Mg.frustum(P + 0.33 * u, P + 0.39 * u, 0.02, 0.05, H(3), 14)
    Mg.sphere(P + 0.425 * u, 0.045, H(0), seg=12)
    mm = Mg.finish()
    Ml = MB("MagnifierLens")
    Ml.cyl(0.0, 0.0, -0.012, 0.012, Rr - 0.01, "glass_clear", seg=32, mx=mxr)
    ml = Ml.finish()
    for i, deg in enumerate((-20.0, 35.0, 90.0, 145.0, 200.0)):
        a = math.radians(deg)
        x, y = 5.25 * math.cos(a), 5.25 * math.sin(a)
        # local +X must point to the table centre
        inst(mm, "MagnifierArm_%d" % i, C_LAND, x, y, top, a + PI)
        inst(ml, "MagnifierLens_%d" % i, C_LAND, x, y, top, a + PI, shadow=False)


# --------------------------------------------------------------------------
# checks: floating and overlapping
# --------------------------------------------------------------------------
def rect_dist(px, py, cx, cy, hx, hy):
    dx = max(abs(px - cx) - hx, 0.0)
    dy = max(abs(py - cy) - hy, 0.0)
    return math.hypot(dx, dy)


def validate():
    issues = []
    # 1) plots inside the site, on the raised block, and clear of each other
    for i, (n, cx, cy, hx, hy, h) in enumerate(BUILDINGS):
        if abs(cx) + hx > SITE or abs(cy) + hy > SITE:
            issues.append("building outside site: %s" % n)
        for sx in (-1, 1):
            for sy in (-1, 1):
                if abs(ground_z(cx + sx * hx, cy + sy * hy) - KERB) > 1e-6 or \
                        (abs(cx + sx * hx) <= PLAZA and abs(cy + sy * hy) <= PLAZA):
                    issues.append("building corner not on a plot: %s" % n)
        for (n2, cx2, cy2, hx2, hy2, h2) in BUILDINGS[i + 1:]:
            if abs(cx - cx2) < hx + hx2 - 1e-6 and abs(cy - cy2) < hy + hy2 - 1e-6:
                issues.append("buildings overlap: %s / %s" % (n, n2))
    # 2) props: uniform support under the footprint, no prop-prop or prop-building clash
    for i, p in enumerate(PROPS):
        gz = ground_z(p["x"], p["y"])
        for dx, dy in ((p["r"], 0), (-p["r"], 0), (0, p["r"]), (0, -p["r"])):
            if abs(ground_z(p["x"] + dx, p["y"] + dy) - gz) > 1e-6:
                issues.append("prop straddles a level change: %s" % p["name"])
                break
        if abs(p["x"]) + p["r"] > SITE or abs(p["y"]) + p["r"] > SITE:
            issues.append("prop outside site: %s" % p["name"])
        for (n, cx, cy, hx, hy, h) in BUILDINGS:
            d = rect_dist(p["x"], p["y"], cx, cy, hx, hy)
            if d < p["r"]:
                issues.append("prop inside building: %s / %s" % (p["name"], n))
            elif p["crown"] > 0 and d < p["crown"] - 0.3:
                issues.append("tree crown cuts into building: %s / %s (%.2f m)" % (p["name"], n, d))
        for q in PROPS[i + 1:]:
            d = math.hypot(p["x"] - q["x"], p["y"] - q["y"])
            if d < p["r"] + q["r"]:
                issues.append("props overlap: %s / %s (%.2f m)" % (p["name"], q["name"], d))
        # landmark exclusion: canopy disc and the handle strip
        if math.hypot(p["x"], p["y"]) < 11.6 + p["r"]:
            issues.append("prop inside landmark zone: %s" % p["name"])
        reach = max(p["r"], p["crown"])
        if abs(p["x"]) < 2.4 + reach and -24.2 - reach < p["y"] < -9.0:
            issues.append("prop over the handle canopy: %s" % p["name"])
    # 3) measured on the real geometry: lowest point of each instanced prop sits on its ground level
    floating = 0
    for p in PROPS:
        ob = bpy.data.objects.get(p["name"])
        zmin = min((ob.matrix_world @ Vector(c)).z for c in ob.bound_box)
        if abs(zmin - ground_z(p["x"], p["y"])) > 0.005:
            floating += 1
            issues.append("prop not seated: %s (%.3f m)" % (p["name"], zmin - ground_z(p["x"], p["y"])))
    for (n, cx, cy, hx, hy, h) in BUILDINGS:
        ob = bpy.data.objects.get(n)
        zmin = min((ob.matrix_world @ Vector(c)).z for c in ob.bound_box)
        if abs(zmin - KERB) > 0.005:
            issues.append("building not seated: %s (%.3f m)" % (n, zmin - KERB))
    return issues


def count_tris(coll):
    inst_total = 0
    uniq = {}
    objs = 0
    for ob in coll.all_objects:
        if ob.type != "MESH":
            continue
        objs += 1
        me = ob.data
        if me.name not in uniq:
            me.calc_loop_triangles()
            uniq[me.name] = len(me.loop_triangles)
        inst_total += uniq[me.name]
    return dict(objects=objs, unique_meshes=len(uniq), triangles_instanced=inst_total, triangles_unique=sum(uniq.values()))


def glb_stats(path):
    with open(path, "rb") as f:
        magic, ver, length = struct.unpack("<4sII", f.read(12))
        clen, ctype = struct.unpack("<II", f.read(8))
        js = json.loads(f.read(clen).decode("utf-8"))
    acc = js.get("accessors", [])
    per_mesh = []
    for m in js.get("meshes", []):
        t = 0
        for pr in m.get("primitives", []):
            if "indices" in pr:
                t += acc[pr["indices"]]["count"] // 3
            else:
                t += acc[pr["attributes"]["POSITION"]]["count"] // 3
        per_mesh.append(t)
    nodes = [n for n in js.get("nodes", []) if "mesh" in n]
    return dict(bytes=os.path.getsize(path), meshes=len(per_mesh), mesh_nodes=len(nodes),
                triangles_unique=sum(per_mesh), triangles_drawn=sum(per_mesh[n["mesh"]] for n in nodes),
                materials=len(js.get("materials", [])), images=len(js.get("images", [])),
                extensions=js.get("extensionsUsed", []))


# --------------------------------------------------------------------------
# light, cameras, render
# --------------------------------------------------------------------------
def setup_world():
    w = bpy.data.worlds.new("Sky")
    w.use_nodes = True
    nt = w.node_tree
    bg = nt.nodes["Background"]
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_disc = False
    sky.sun_elevation = math.radians(LIGHTS[DESC["light"]["time_of_day"]][1])
    sky.sun_rotation = math.radians(145.0)
    sky.air_density = 1.0
    sky.dust_density = 1.0
    sky.ozone_density = 1.0
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    bg.inputs["Strength"].default_value = 0.13
    SC.world = w
    sd = bpy.data.lights.new("Sun", "SUN")
    sd.energy = 2.7
    sd.angle = math.radians(1.2)
    sd.color = (1.0, 0.96, 0.9)
    so = bpy.data.objects.new("Sun", sd)
    az, el = (math.radians(v) for v in LIGHTS[DESC["light"]["time_of_day"]])
    s = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))
    so.rotation_euler = s.to_track_quat("Z", "Y").to_euler()
    so.location = (0, 0, 120)
    C_RENDER.objects.link(so)


CAMS = {}


def add_cam(key, loc, target, lens):
    cd = bpy.data.cameras.new("Cam_" + key)
    cd.lens = lens
    cd.sensor_width = 36.0
    cd.clip_start = 0.1
    cd.clip_end = 2000.0
    co = bpy.data.objects.new("Cam_" + key, cd)
    co.location = loc
    d = Vector(target) - Vector(loc)
    co.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    C_RENDER.objects.link(co)
    CAMS[key] = co


def setup_cameras():
    for key in ("top", "eye", "landmark"):
        c = DESC["cameras"][key]
        add_cam(key, tuple(c["location"]), tuple(c["target"]), float(c["lens_mm"]))


def setup_render():
    r = SC.render
    r.engine = "CYCLES"
    cy = SC.cycles
    cy.device = "CPU"
    cy.samples = ARGS.samples
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = ARGS.noise
    denoiser = "none"
    try:
        cy.denoiser = "OPENIMAGEDENOISE"
        cy.use_denoising = True
        denoiser = "OPENIMAGEDENOISE"
    except Exception:
        cy.use_denoising = False
    cy.max_bounces = 6
    cy.diffuse_bounces = 3
    cy.glossy_bounces = 3
    cy.transmission_bounces = 6
    cy.transparent_max_bounces = 6
    cy.sample_clamp_indirect = 6.0
    cy.caustics_reflective = False
    cy.caustics_refractive = False
    cy.filter_width = 1.5
    w, h = (int(v) for v in ARGS.res.lower().split("x"))
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    r.image_settings.file_format = "PNG"
    r.image_settings.color_mode = "RGB"
    r.use_persistent_data = True
    r.threads_mode = "AUTO"
    SC.view_settings.view_transform = "Standard"
    SC.view_settings.look = "None"
    SC.view_settings.exposure = ARGS.exposure
    return denoiser


# --------------------------------------------------------------------------
# main
# --------------------------------------------------------------------------
REPORT = dict(blender=bpy.app.version_string, cpu_threads=os.cpu_count(), args=vars(ARGS),
              scene=dict(brand=DESC["brand"]["name"], district=DESC["district"]["name"],
                         landmark=DESC["landmark"]["name"], colors=DESC["brand"]["colors"],
                         pattern=bool(TILE_PATH and os.path.exists(TILE_PATH))))
t0 = time.time()
build_ground()
n_b = build_buildings()
n_p = build_props()
build_landmark()
setup_world()
setup_cameras()
denoiser = setup_render()
bpy.context.view_layer.update()
REPORT["build_seconds"] = round(time.time() - t0, 2)
REPORT["peak_rss_mb_after_build"] = rss_mb()
REPORT["buildings"] = n_b
REPORT["instanced_props"] = n_p
REPORT["trees"] = sum(1 for p in PROPS if p["kind"] == "tree")
REPORT["denoiser"] = denoiser

issues = validate()
REPORT["check_issues"] = issues
REPORT["triangles_blend"] = count_tris(C_DISTRICT)
bbmin = Vector((1e9, 1e9, 1e9))
bbmax = Vector((-1e9, -1e9, -1e9))
for ob in C_DISTRICT.all_objects:
    for c in ob.bound_box:
        p = ob.matrix_world @ Vector(c)
        bbmin = Vector((min(bbmin.x, p.x), min(bbmin.y, p.y), min(bbmin.z, p.z)))
        bbmax = Vector((max(bbmax.x, p.x), max(bbmax.y, p.y), max(bbmax.z, p.z)))
REPORT["extent_m"] = [round(v, 2) for v in (bbmax - bbmin)]
from bpy_extras.object_utils import world_to_camera_view
SC.camera = CAMS["top"]
pts = [Vector((sx * SITE, sy * SITE, 0.0)) for sx in (-1, 1) for sy in (-1, 1)] + \
      [Vector((x, y, h + KERB)) for (n, x, y, hx, hy, h) in BUILDINGS]
uvw = [world_to_camera_view(SC, CAMS["top"], p) for p in pts]
REPORT["top_view_margin"] = round(min(min(u.x, 1 - u.x, u.y, 1 - u.y) for u in uvw), 3)
REPORT["top_view_box"] = [round(v, 3) for v in (min(u.x for u in uvw), max(u.x for u in uvw),
                                                min(u.y for u in uvw), max(u.y for u in uvw))]

tag = ("_" + ARGS.tag) if ARGS.tag else ""
blend_path = os.path.join(ARGS.out, "district.blend")
glb_path = os.path.join(ARGS.out, "district.glb")

t1 = time.time()
bpy.ops.wm.save_as_mainfile(filepath=blend_path, compress=True)
REPORT["blend_save_seconds"] = round(time.time() - t1, 2)
REPORT["blend_bytes"] = os.path.getsize(blend_path)

if not ARGS.no_export:
    import addon_utils
    addon_utils.enable("io_scene_gltf2")
    t2 = time.time()
    for ob in bpy.data.objects:
        ob.select_set(False)
    for ob in C_DISTRICT.all_objects:
        ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=glb_path, export_format="GLB", use_selection=True,
                              export_apply=False, export_yup=True, export_cameras=False, export_lights=False)
    REPORT["glb_export_seconds"] = round(time.time() - t2, 2)
    REPORT["glb"] = glb_stats(glb_path)
    REPORT["peak_rss_mb_after_export"] = rss_mb()

REPORT["renders"] = {}
if not ARGS.no_render:
    for key in [k.strip() for k in ARGS.views.split(",") if k.strip()]:
        SC.camera = CAMS[key]
        path = os.path.join(ARGS.out, "render_%s%s.png" % (key, tag))
        SC.render.filepath = path
        t3 = time.time()
        bpy.ops.render.render(write_still=True)
        REPORT["renders"][key] = dict(file=os.path.basename(path), seconds=round(time.time() - t3, 1),
                                      peak_rss_mb_so_far=rss_mb())

REPORT["peak_rss_mb_total"] = rss_mb()
REPORT["total_seconds"] = round(time.time() - T_START, 1)
with open(os.path.join(ARGS.out, "report%s.json" % tag), "w") as f:
    json.dump(REPORT, f, indent=2, ensure_ascii=False)
print("REPORT_JSON " + json.dumps(REPORT, ensure_ascii=False))
