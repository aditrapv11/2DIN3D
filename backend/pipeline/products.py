"""Product registry: the single source of truth for what PLATEPRESS makes.

Every entry drives request validation (app.py), footprint geometry (base.py)
and the 3MF build (build3mf.py). The frontend mirrors the UI-facing facts in
PRODUCT_SPECS (App.tsx) and CONTRACT.md documents both - change them together.

Keys:
  t_color      color inlay depth, mm
  t_total      slab thickness, mm. For the tray this is the FLOOR; the wall
               adds wall['h'] on top of it.
  face         'down' = art at z=0, printed front-face-down, mirrored in X so
               the flipped print matches the artwork (bookmark/coaster/etc).
               'up' = art inlaid at the TOP of the slab, NOT mirrored - a
               walled tray cannot print face-down.
  bases        allowed footprint shapes. 'none' = bare artwork silhouette.
               When 'none' is absent the base is mandatory (the geometry
               needs it: lug holes, plaque, walls).
  margin_mm    rim between the artwork and the base edge (or wall inner face).
  min/max/def_mm  length_mm bounds + default. Semantics per product are in
               CONTRACT.md (base size / plaque width / tray outer footprint).
  lug          hanger tab grown from the base top edge, hole punched through
               all layers: {'hole': 'ring', 'hole_d': mm} or
               {'hole': 'slot', 'slot_w': mm, 'slot_h': mm}.
  corner_holes product honors the generate-time `holes` flag (sign hanging
               holes, one per plaque corner).
  wall         perimeter wall ring (tray): {'h': height above the floor top,
               't': thickness}. The wall prints in the Outline slot.
"""

PRODUCTS = {
    'bookmark': {
        't_color': 0.6, 't_total': 1.2, 'face': 'down',
        'bases': ('none',), 'margin_mm': 3.0,
        'min_mm': 80, 'max_mm': 250, 'def_mm': 150,
    },
    'coaster': {
        't_color': 1.0, 't_total': 4.3, 'face': 'down',
        'bases': ('none', 'disc', 'square'), 'margin_mm': 3.0,
        'min_mm': 60, 'max_mm': 150, 'def_mm': 95,
    },
    'keychain': {
        't_color': 0.8, 't_total': 2.4, 'face': 'down',
        'bases': ('disc', 'square'), 'margin_mm': 3.0,
        'min_mm': 35, 'max_mm': 60, 'def_mm': 45,
        'lug': {'hole': 'ring', 'hole_d': 5.0},
    },
    'bagtag': {
        't_color': 0.8, 't_total': 2.4, 'face': 'down',
        'bases': ('disc', 'square'), 'margin_mm': 3.0,
        'min_mm': 50, 'max_mm': 90, 'def_mm': 70,
        'lug': {'hole': 'slot', 'slot_w': 14.0, 'slot_h': 4.0},
    },
    'sign': {
        't_color': 0.8, 't_total': 3.0, 'face': 'down',
        'bases': ('rect', 'pill', 'pennant'), 'margin_mm': 10.0,
        'min_mm': 100, 'max_mm': 220, 'def_mm': 160,
        'corner_holes': True,
    },
    'tray': {
        't_color': 0.8, 't_total': 3.0, 'face': 'up',
        'bases': ('disc', 'octagon'), 'margin_mm': 5.0,
        'min_mm': 150, 'max_mm': 250, 'def_mm': 220,
        'wall': {'h': 13.0, 't': 2.5},
    },
}

# Sign plaque height as a fraction of its width (length_mm). The pennant's
# point eats into the art area - see base.py inner-fit handling.
SIGN_ASPECT = {'rect': 0.375, 'pill': 0.375, 'pennant': 1.0 / 3.0}

# Sign corner hanging holes (when `holes` is requested).
SIGN_HOLE_D = 4.0       # diameter
SIGN_HOLE_INSET = 7.0   # hole center distance from each plaque corner edge

# Lug pad wall: solid material around the hole/slot.
LUG_WALL_MM = 3.0
