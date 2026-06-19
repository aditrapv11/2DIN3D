import { useEffect, useRef, useState } from 'react';
import {
  AmbientLight,
  Box3,
  BoxGeometry,
  Color,
  DirectionalLight,
  GridHelper,
  Group,
  LineBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import type { Dims, Part } from '../api';
import { downloadUrl } from '../api';

interface Props {
  jobId: string;
  parts: Part[];
  dims: Dims;
}

// Lying flat: w = cover short side (X), d = cover long side (Z), h = spine thickness (Y)
const BOOK_SIZES = {
  'mass-market': { label: 'MASS MARKET', sub: '108 × 175 mm', w: 108, d: 175, h: 20 },
  trade:         { label: 'TRADE',       sub: '152 × 229 mm', w: 152, d: 229, h: 24 },
  a5:            { label: 'A5',          sub: '148 × 210 mm', w: 148, d: 210, h: 22 },
} as const;
type BookSizeKey = keyof typeof BOOK_SIZES;

/** Rounded-rect Shape for the plate (echoes a P1S build plate). */
function roundedRect(w: number, h: number, r: number): Shape {
  const s = new Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function disposeObject(root: Group | Scene): void {
  root.traverse((obj) => {
    if (obj instanceof Mesh) {
      obj.geometry.dispose();
      const mat: unknown = obj.material;
      if (Array.isArray(mat)) mat.forEach((m) => (m as { dispose(): void }).dispose());
      else if (mat && typeof (mat as { dispose?: unknown }).dispose === 'function')
        (mat as { dispose(): void }).dispose();
    } else if (obj instanceof GridHelper) {
      obj.geometry.dispose();
      const mat: unknown = obj.material;
      if (mat && typeof (mat as { dispose?: unknown }).dispose === 'function')
        (mat as { dispose(): void }).dispose();
    }
  });
}

/**
 * In-browser 3D preview of the generated 3MF, sitting on a printer-plate stage.
 * 3MF is z-up with the front face at z=0; we rotate the model so the FRONT
 * (the art) faces UP — the user sees the finished print as it will look,
 * even though it prints face-down on the plate.
 * Render-on-demand: frames are drawn only on control changes / resize / load.
 */
export default function Preview3D({ jobId, parts, dims }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [showBook, setShowBook] = useState(false);
  const [bookSizeKey, setBookSizeKey] = useState<BookSizeKey>('trade');

  // Refs for cross-effect communication (book effect needs scene/render without
  // triggering a full Three.js teardown when only book state changes)
  const sceneRef = useRef<Scene | null>(null);
  const renderRef = useRef<(() => void) | null>(null);
  const bookGroupRef = useRef<Group | null>(null);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    setStatus('loading');

    // ── renderer / scene / camera ────────────────────────────────────────
    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(mount.clientWidth || 1, mount.clientHeight || 1);
    renderer.outputColorSpace = SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const scene = new Scene(); // transparent — the bench theme shows through
    sceneRef.current = scene;

    const camera = new PerspectiveCamera(
      36,
      (mount.clientWidth || 1) / (mount.clientHeight || 1),
      0.1,
      4000,
    );

    const ambient = new AmbientLight(0xfff4e6, 0.85);
    const key = new DirectionalLight(0xffffff, 2.2);
    const fill = new DirectionalLight(0xffd9b0, 0.5);
    scene.add(ambient, key, fill);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;

    let disposed = false;
    let rafPending = false;
    const render = () => {
      if (disposed || rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        if (!disposed) renderer.render(scene, camera);
      });
    };
    renderRef.current = render;
    controls.addEventListener('change', render);

    // ── plate stage: brushed-dark slab + faint grid, sized to the build ──
    const stage = new Group();
    const span = Math.max(dims.x_mm, dims.y_mm);
    const plateW = dims.x_mm + Math.max(16, span * 0.3);
    const plateH = dims.y_mm + Math.max(16, span * 0.3);
    const plateGeo = new ShapeGeometry(roundedRect(plateW, plateH, Math.min(plateW, plateH) * 0.08));
    const plateMat = new MeshStandardMaterial({ color: 0x221d16, roughness: 0.92, metalness: 0.25 });
    const plate = new Mesh(plateGeo, plateMat);
    plate.rotation.x = -Math.PI / 2; // lie flat (XZ plane)
    plate.position.y = -0.15;
    stage.add(plate);

    const grid = new GridHelper(Math.max(plateW, plateH) * 0.92, 12, 0x51463a, 0x382f24);
    const gridMat = grid.material as LineBasicMaterial;
    gridMat.transparent = true;
    gridMat.opacity = 0.35;
    grid.position.y = 0.02;
    stage.add(grid);
    scene.add(stage);

    // ── load the 3MF from the existing download endpoint ─────────────────
    const loader = new ThreeMFLoader();
    let model: Group | null = null;

    loader.load(
      downloadUrl(jobId),
      (object) => {
        if (disposed) {
          disposeObject(object);
          return;
        }
        // Color meshes by part order: build items arrive in document order,
        // which matches the `parts` array of the generate response.
        const meshes: Mesh[] = [];
        object.traverse((o) => {
          if (o instanceof Mesh) meshes.push(o);
        });
        meshes.forEach((mesh, i) => {
          const part = parts[Math.min(i, parts.length - 1)];
          const rgb: [number, number, number] = part ? part.display : [128, 128, 128];
          const old: unknown = mesh.material;
          if (old && typeof (old as { dispose?: unknown }).dispose === 'function')
            (old as { dispose(): void }).dispose();
          mesh.material = new MeshStandardMaterial({
            color: new Color().setRGB(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, SRGBColorSpace),
            roughness: 0.55,
            metalness: 0.05,
          });
        });

        // 3MF is z-up, three.js is y-up: rotate +90° about X so the model lies
        // flat with its front face (z=0) UP — art-side toward the camera.
        // (It still prints face-down; this view shows the finished front.)
        object.rotation.x = Math.PI / 2;
        object.updateMatrixWorld(true);
        const box = new Box3().setFromObject(object);
        const center = box.getCenter(new Vector3());
        object.position.x -= center.x;
        object.position.z -= center.z;
        object.position.y -= box.min.y; // bottom flush with the plate

        model = object;
        scene.add(object);

        // camera auto-fit at a pleasant 3/4 angle
        const radius = Math.max(box.getSize(new Vector3()).length() / 2, dims.z_mm, 1);
        const dist = (radius / Math.tan((camera.fov * Math.PI) / 360)) * 1.15;
        const dir = new Vector3(0.72, 0.62, 0.82).normalize();
        camera.position.copy(dir.multiplyScalar(dist));
        camera.near = dist / 100;
        camera.far = dist * 20;
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        key.position.copy(camera.position).add(new Vector3(radius, radius * 1.4, 0));
        fill.position.set(-radius * 2, radius, -radius * 2);
        controls.target.set(0, dims.z_mm / 2, 0);
        controls.update();

        setStatus('ready');
        render();
      },
      undefined,
      () => {
        if (!disposed) setStatus('error');
      },
    );

    // ── resize handling ──────────────────────────────────────────────────
    const ro = new ResizeObserver(() => {
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (w === 0 || h === 0) return; // hidden (e.g. FLAT tab active)
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      render();
    });
    ro.observe(mount);

    return () => {
      disposed = true;
      sceneRef.current = null;
      renderRef.current = null;
      ro.disconnect();
      controls.removeEventListener('change', render);
      controls.dispose();
      if (model) disposeObject(model);
      disposeObject(stage);
      plateGeo.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === mount) mount.removeChild(renderer.domElement);
    };
  }, [jobId, parts, dims]);

  // ── book reference: add/remove ghost box when state changes ─────────────
  // jobId in deps so this re-runs after the main effect recreates the scene.
  useEffect(() => {
    const scene = sceneRef.current;

    if (bookGroupRef.current) {
      scene?.remove(bookGroupRef.current);
      disposeObject(bookGroupRef.current);
      bookGroupRef.current = null;
    }

    if (!showBook || !scene) return;

    const sz = BOOK_SIZES[bookSizeKey];
    // w=X (short side), h=Y (spine thickness lying flat), d=Z (long side)
    const geo = new BoxGeometry(sz.w, sz.h, sz.d);
    const mat = new MeshStandardMaterial({
      color: 0xc8b59a,
      transparent: true,
      opacity: 0.30,
      roughness: 0.88,
      metalness: 0.0,
    });
    const mesh = new Mesh(geo, mat);
    // Sit on y=0 flush with the plate; offset to the right of the model
    mesh.position.set(dims.x_mm / 2 + 10 + sz.w / 2, sz.h / 2, 0);

    const group = new Group();
    group.add(mesh);
    bookGroupRef.current = group;
    scene.add(group);
    renderRef.current?.();

    return () => {
      if (bookGroupRef.current) {
        sceneRef.current?.remove(bookGroupRef.current);
        disposeObject(bookGroupRef.current);
        bookGroupRef.current = null;
      }
    };
  }, [showBook, bookSizeKey, dims.x_mm, jobId]);

  return (
    <div className="stage-3d-wrap">
      <div ref={mountRef} className="stage-3d" aria-label="3D preview of the generated model" />
      {status === 'loading' && (
        <div className="stage-3d-overlay">
          <span className="dz-spinner" aria-hidden="true" />
          <span className="stage-3d-msg">fetching the .3mf…</span>
        </div>
      )}
      {status === 'error' && (
        <div className="stage-3d-overlay">
          <span className="stage-3d-msg stage-3d-err">couldn&apos;t load the 3MF — try the download instead</span>
        </div>
      )}
      {status === 'ready' && (
        <>
          <div className="book-ref-control">
            <label className="book-ref-toggle">
              <input
                type="checkbox"
                checked={showBook}
                onChange={(e) => setShowBook(e.target.checked)}
              />
              <span>BOOK REF</span>
            </label>
            {showBook && (
              <div className="book-ref-sizes">
                {(Object.entries(BOOK_SIZES) as [BookSizeKey, typeof BOOK_SIZES[BookSizeKey]][]).map(
                  ([key, sz]) => (
                    <button
                      key={key}
                      className={`book-ref-size-btn${bookSizeKey === key ? ' is-active' : ''}`}
                      onClick={() => setBookSizeKey(key)}
                    >
                      <span className="book-ref-size-label">{sz.label}</span>
                      <span className="book-ref-size-sub">{sz.sub}</span>
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
          <span className="stage-3d-hint">shown art-side up — it prints face-down on the plate · drag to orbit · scroll to zoom</span>
        </>
      )}
    </div>
  );
}
