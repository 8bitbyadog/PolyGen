import React, { useState, useRef, useEffect, useMemo, useImperativeHandle, forwardRef } from "react";
import { createRoot } from "react-dom/client";
import { GoogleGenAI, Type } from "@google/genai";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { OBJExporter } from "three/examples/jsm/exporters/OBJExporter.js";
import {
  Box,
  Layers,
  Palette,
  Play,
  Download,
  Upload,
  PenTool,
  Loader2,
  Trash2,
  Sparkles,
  MoreHorizontal,
  Share2,
  Undo,
  Maximize2
} from "lucide-react";

// --- Types ---

type BlockStep = {
  name: string;
  position: [number, number, number]; // x, y, z
  size: [number, number, number]; // w, h, d
  rotation: [number, number, number]; // x, y, z in degrees
  color: string; // hex
  description: string; // Description of the modeling step
};

type AppMode = "idle" | "generating" | "viewing";

// --- Gemini Configuration ---

const SYSTEM_INSTRUCTION = `
You are an expert 3D Technical Artist specializing in Low-Poly and Voxel art (Blockbench style).
Your goal is to generate a JSON construction plan for a game-ready 3D asset.

Guidelines:
1.  **Aesthetics**: Create clean, readable silhouettes. Use vibrant, harmonious color palettes.
2.  **Structure**: Build the object using Cuboids (Boxes). Think about the hierarchy: Body first, then limbs, then details.
3.  **Scale**: 1 unit = 1 pixel/voxel. A standard character is ~24-32 units high. The floor is at Y=0.
4.  **Rotation**: You may rotate blocks freely for dynamic shapes (e.g., angled sword blades, ears), but keep main structural elements aligned when possible for easier rigging later.
5.  **Output**: STRICTLY return a JSON array of steps. No markdown, no conversational text.

Schema:
Array<{
  name: string;
  position: [x, y, z];
  size: [width, height, depth];
  rotation: [x, y, z] (degrees);
  color: string (hex);
  description: string (short log message);
}>
`;

// --- Three.js Component ---

interface ThreeCanvasProps {
  modelSteps: BlockStep[];
  isAnimating: boolean;
}

interface ThreeCanvasHandle {
  exportGLTF: () => void;
  exportOBJ: () => void;
}

const ThreeCanvas = forwardRef<ThreeCanvasHandle, ThreeCanvasProps>(({ modelSteps, isAnimating }, ref) => {
  const mountRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const modelGroupRef = useRef<THREE.Group | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  
  // Expose export methods
  useImperativeHandle(ref, () => ({
    exportGLTF: () => {
      if (!modelGroupRef.current) return;
      const exporter = new GLTFExporter();
      exporter.parse(
        modelGroupRef.current,
        (result) => {
          const output = JSON.stringify(result, null, 2);
          const blob = new Blob([result as ArrayBuffer], { type: 'application/octet-stream' });
          saveBlob(blob, 'polygen-model.glb');
        },
        (error) => console.error('An error happened during GLTF export:', error),
        { binary: true }
      );
    },
    exportOBJ: () => {
      if (!modelGroupRef.current) return;
      const exporter = new OBJExporter();
      const result = exporter.parse(modelGroupRef.current);
      const blob = new Blob([result], { type: 'text/plain' });
      saveBlob(blob, 'polygen-model.obj');
    }
  }));

  const saveBlob = (blob: Blob, filename: string) => {
    const link = document.createElement('a');
    link.style.display = 'none';
    document.body.appendChild(link);
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    document.body.removeChild(link);
  };

  // Init Three.js
  useEffect(() => {
    if (!mountRef.current) return;

    // Scene Setup
    const scene = new THREE.Scene();
    scene.background = null; // Transparent for CSS background
    // Fog for depth in the "gallery"
    scene.fog = new THREE.FogExp2(0x101015, 0.015);
    sceneRef.current = scene;

    // Model Group (Root for all generated parts)
    const modelGroup = new THREE.Group();
    scene.add(modelGroup);
    modelGroupRef.current = modelGroup;

    // Camera
    const camera = new THREE.PerspectiveCamera(45, mountRef.current.clientWidth / mountRef.current.clientHeight, 0.1, 1000);
    camera.position.set(40, 30, 40);
    cameraRef.current = camera;

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(mountRef.current.clientWidth, mountRef.current.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Tone mapping for better colors
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    mountRef.current.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Controls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.05;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 0.5;
    
    // Lighting (Studio Setup)
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.4);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.0);
    keyLight.position.set(20, 50, 20);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.width = 2048;
    keyLight.shadow.mapSize.height = 2048;
    keyLight.shadow.bias = -0.0001;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xbfdbfe, 0.6); // Blueish fill
    fillLight.position.set(-20, 10, -20);
    scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffd700, 0.5); // Warm rim
    rimLight.position.set(-10, 20, 30);
    scene.add(rimLight);

    // Floor (Grid)
    const gridHelper = new THREE.GridHelper(100, 100, 0x333333, 0x111111);
    gridHelper.position.y = -0.01;
    scene.add(gridHelper);
    
    // Reflective Floor Plane
    const planeGeo = new THREE.PlaneGeometry(200, 200);
    const planeMat = new THREE.MeshStandardMaterial({ 
        color: 0x050505, 
        roughness: 0.1, 
        metalness: 0.5 
    });
    const plane = new THREE.Mesh(planeGeo, planeMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = -0.1;
    plane.receiveShadow = true;
    scene.add(plane);

    // Loop
    let reqId: number;
    const animate = () => {
      reqId = requestAnimationFrame(animate);
      if(!isAnimating) controls.update(); // Only auto-rotate if not manually building? actually always rotate slowly is nice
      renderer.render(scene, camera);
    };
    animate();

    const handleResize = () => {
      if (!mountRef.current || !camera || !renderer) return;
      camera.aspect = mountRef.current.clientWidth / mountRef.current.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mountRef.current.clientWidth, mountRef.current.clientHeight);
    };
    window.addEventListener("resize", handleResize);

    return () => {
      window.removeEventListener("resize", handleResize);
      cancelAnimationFrame(reqId);
      if (mountRef.current) mountRef.current.removeChild(renderer.domElement);
      renderer.dispose();
    };
  }, []);

  // Sync Logic
  useEffect(() => {
    const group = modelGroupRef.current;
    if (!group) return;

    // Simple diffing: If steps is empty, clear group. 
    // If steps > current children, add new ones.
    // This supports the "sequencer" animation.
    
    if (modelSteps.length === 0) {
      group.clear();
      return;
    }

    if (modelSteps.length > group.children.length) {
      // Add only the new steps
      const startIndex = group.children.length;
      for (let i = startIndex; i < modelSteps.length; i++) {
        const step = modelSteps[i];
        const geometry = new THREE.BoxGeometry(step.size[0], step.size[1], step.size[2]);
        const material = new THREE.MeshStandardMaterial({
          color: step.color,
          roughness: 0.7,
          metalness: 0.1,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(step.position[0], step.position[1], step.position[2]);
        mesh.rotation.set(
          THREE.MathUtils.degToRad(step.rotation[0]),
          THREE.MathUtils.degToRad(step.rotation[1]),
          THREE.MathUtils.degToRad(step.rotation[2])
        );
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.name = step.name;
        
        // Pop in animation
        mesh.scale.set(0,0,0);
        group.add(mesh);
        
        // Simple manual tween for scale
        let s = 0;
        const pop = () => {
            s += (1 - s) * 0.2;
            if (1 - s > 0.01) {
                mesh.scale.set(s,s,s);
                requestAnimationFrame(pop);
            } else {
                mesh.scale.set(1,1,1);
            }
        }
        pop();
      }
    }
  }, [modelSteps]);

  return <div ref={mountRef} className="w-full h-full" />;
});
ThreeCanvas.displayName = "ThreeCanvas";

// --- Drawing Pad ---
// (Kept largely same but restyled)
const DrawingPad = ({ onExport, onClose }: { onExport: (data: string) => void, onClose: () => void }) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const [isDrawing, setIsDrawing] = useState(false);
    const [color, setColor] = useState("#000000");
  
    useEffect(() => {
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      }
    }, []);
  
    const getPos = (e: React.MouseEvent | React.TouchEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return { x: 0, y: 0 };
      const rect = canvas.getBoundingClientRect();
      const clientX = 'touches' in e ? e.touches[0].clientX : (e as React.MouseEvent).clientX;
      const clientY = 'touches' in e ? e.touches[0].clientY : (e as React.MouseEvent).clientY;
      return {
        x: clientX - rect.left,
        y: clientY - rect.top
      };
    };
  
    const startDrawing = (e: React.MouseEvent | React.TouchEvent) => {
      setIsDrawing(true);
      draw(e);
    };
  
    const stopDrawing = () => {
      setIsDrawing(false);
    };
  
    const draw = (e: React.MouseEvent | React.TouchEvent) => {
      if (!isDrawing) return;
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const { x, y } = getPos(e);
        ctx.lineWidth = 4;
        ctx.lineCap = "round";
        ctx.strokeStyle = color;
        
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, y);
      }
    };
  
    const handleExport = () => {
        if(canvasRef.current) {
            const data = canvasRef.current.toDataURL("image/png");
            const base64 = data.split(',')[1];
            onExport(base64);
            onClose();
        }
    }
  
    return (
      <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
        <div className="glass-panel p-6 rounded-2xl flex flex-col gap-4 max-w-md w-full animate-float">
          <div className="flex justify-between items-center text-white">
              <h3 className="font-semibold flex items-center gap-2 text-lg"><PenTool size={20}/> Sketch Concept</h3>
              <button onClick={onClose} className="text-white/50 hover:text-white transition-colors"><Trash2 size={20}/></button>
          </div>
          <canvas
            ref={canvasRef}
            width={400}
            height={400}
            className="bg-white rounded-lg cursor-crosshair touch-none shadow-inner w-full aspect-square"
            onMouseDown={(e) => { setIsDrawing(true); const {x,y} = getPos(e); const ctx=canvasRef.current?.getContext('2d'); ctx?.beginPath(); ctx?.moveTo(x,y); }}
            onMouseUp={stopDrawing}
            onMouseMove={draw}
            onMouseLeave={stopDrawing}
            onTouchStart={(e) => { setIsDrawing(true); const {x,y} = getPos(e); const ctx=canvasRef.current?.getContext('2d'); ctx?.beginPath(); ctx?.moveTo(x,y); }}
            onTouchEnd={stopDrawing}
            onTouchMove={draw}
          />
          <div className="flex gap-4 justify-between items-center">
              <div className="flex gap-2">
                  {['#000000', '#EF4444', '#22C55E', '#3B82F6', '#EAB308'].map(c => (
                      <button 
                          key={c}
                          onClick={() => {setColor(c); setIsDrawing(false);}}
                          className={`w-8 h-8 rounded-full border-2 transition-transform hover:scale-110 ${color === c ? 'border-white scale-110 shadow-lg' : 'border-transparent'}`}
                          style={{background: c}}
                      />
                  ))}
              </div>
              <button onClick={handleExport} className="bg-blue-600 hover:bg-blue-500 text-white px-6 py-2 rounded-full font-medium transition-colors shadow-lg shadow-blue-500/30">
                  Use Sketch
              </button>
          </div>
        </div>
      </div>
    );
};

// --- Main App ---

const App = () => {
  const [prompt, setPrompt] = useState("");
  const [generatedSteps, setGeneratedSteps] = useState<BlockStep[]>([]);
  const [visibleSteps, setVisibleSteps] = useState<BlockStep[]>([]);
  const [status, setStatus] = useState<AppMode>("idle");
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [statusMsg, setStatusMsg] = useState("Ready to build");
  const [imageData, setImageData] = useState<string | null>(null); 
  const [showDraw, setShowDraw] = useState(false);
  const canvasRef = useRef<ThreeCanvasHandle>(null);

  const ai = useMemo(() => new GoogleGenAI({ apiKey: process.env.API_KEY }), []);

  const handleGenerate = async () => {
    if (!prompt && !imageData) return;
    setStatus("generating");
    setStatusMsg("Architecting structure...");
    setGeneratedSteps([]);
    setVisibleSteps([]);
    setCurrentStepIndex(0);

    try {
      let parts: any[] = [];
      
      if (imageData) {
          parts.push({ inlineData: { mimeType: "image/png", data: imageData } });
          parts.push({ text: `Create a low-poly 3D model based on this sketch/image and the description: "${prompt}". Return a JSON array of cubes that form a complete object.` });
      } else {
          parts.push({ text: `Create a low-poly 3D model of: ${prompt}. Return a JSON array of cubes.` });
      }

      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: { parts },
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                position: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                size: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                rotation: { type: Type.ARRAY, items: { type: Type.NUMBER } },
                color: { type: Type.STRING },
                description: { type: Type.STRING },
              },
              required: ["name", "position", "size", "rotation", "color", "description"]
            },
          },
        },
      });

      const jsonText = response.text;
      if (jsonText) {
        const steps = JSON.parse(jsonText) as BlockStep[];
        setGeneratedSteps(steps);
        setStatus("viewing");
        setStatusMsg("Constructing mesh...");
      }

    } catch (e) {
      console.error(e);
      setStatusMsg("Error connecting to AI Architect.");
      setStatus("idle");
    }
  };

  // Animation Loop
  useEffect(() => {
    if (status === "viewing" && generatedSteps.length > 0) {
      if (currentStepIndex < generatedSteps.length) {
        const timer = setTimeout(() => {
          const step = generatedSteps[currentStepIndex];
          setVisibleSteps((prev) => [...prev, step]);
          setStatusMsg(`> ${step.description || "Assembling..."}`);
          setCurrentStepIndex((prev) => prev + 1);
        }, 150); // Faster build speed for better UX
        return () => clearTimeout(timer);
      } else {
          setStatusMsg("Generation Complete. Ready for Export.");
      }
    }
  }, [status, currentStepIndex, generatedSteps]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (file) {
          const reader = new FileReader();
          reader.onloadend = () => {
              const base64 = (reader.result as string).split(',')[1];
              setImageData(base64);
              setStatusMsg(`Image loaded: ${file.name}`);
          };
          reader.readAsDataURL(file);
      }
  }

  return (
    <div className="w-full h-full relative">
      
      {/* 3D Viewport Layer */}
      <div className="absolute inset-0 z-0 bg-[#0f0f11]">
        <ThreeCanvas ref={canvasRef} modelSteps={visibleSteps} isAnimating={status === "viewing"} />
      </div>

      {/* Top Header / Toolbar */}
      <div className="absolute top-0 left-0 right-0 p-6 z-20 flex justify-between items-start pointer-events-none">
          {/* Brand */}
          <div className="glass-panel px-4 py-2 rounded-xl flex items-center gap-3 pointer-events-auto">
              <div className="bg-blue-500 p-2 rounded-lg shadow-lg shadow-blue-500/20">
                  <Box size={20} className="text-white" />
              </div>
              <div>
                  <h1 className="font-bold text-white leading-tight">PolyGen</h1>
                  <p className="text-[10px] text-gray-400 uppercase tracking-wider font-medium">Gallery Edition</p>
              </div>
          </div>

          {/* Export Controls */}
          {generatedSteps.length > 0 && (
             <div className="glass-panel p-2 rounded-xl flex flex-col gap-2 pointer-events-auto animate-float">
                 <button 
                    onClick={() => canvasRef.current?.exportGLTF()}
                    className="flex items-center gap-3 px-4 py-2 hover:bg-white/10 rounded-lg text-sm transition-colors text-white group"
                 >
                     <div className="bg-green-500/20 p-1.5 rounded text-green-400 group-hover:text-green-300">
                         <Download size={16} />
                     </div>
                     <div className="text-left">
                         <div className="font-medium">Export GLTF</div>
                         <div className="text-[10px] text-gray-400">Game Ready (.glb)</div>
                     </div>
                 </button>
                 <div className="h-px bg-white/10 mx-2"></div>
                 <button 
                    onClick={() => canvasRef.current?.exportOBJ()}
                    className="flex items-center gap-3 px-4 py-2 hover:bg-white/10 rounded-lg text-sm transition-colors text-white group"
                 >
                     <div className="bg-orange-500/20 p-1.5 rounded text-orange-400 group-hover:text-orange-300">
                         <Box size={16} />
                     </div>
                     <div className="text-left">
                         <div className="font-medium">Export OBJ</div>
                         <div className="text-[10px] text-gray-400">Legacy (.obj)</div>
                     </div>
                 </button>
             </div>
          )}
      </div>

      {/* Bottom Floating Command Bar */}
      <div className="absolute bottom-8 left-0 right-0 z-20 flex flex-col items-center gap-4 pointer-events-none">
          
          {/* Status Indicator */}
          <div className={`
              px-4 py-1.5 rounded-full text-xs font-mono font-medium backdrop-blur-md transition-all
              ${status === 'generating' || status === 'viewing' ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30' : 'bg-black/40 text-gray-500 border border-white/5'}
          `}>
              {status === 'generating' && <Loader2 className="inline mr-2 animate-spin w-3 h-3" />}
              {statusMsg}
          </div>

          {/* Input Area */}
          <div className="glass-panel p-2 rounded-2xl w-full max-w-2xl mx-4 flex flex-col gap-2 pointer-events-auto shadow-2xl shadow-black/50">
             
             {/* Text Input */}
             <div className="flex items-center gap-2 px-2">
                 <div className="p-2 text-blue-400">
                     <Sparkles size={20} />
                 </div>
                 <input 
                    type="text" 
                    placeholder="Describe a 3D object to generate (e.g., 'A low-poly medieval chest with gold trim')"
                    className="flex-1 bg-transparent border-none focus:ring-0 text-white placeholder-gray-500 py-3 text-sm"
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleGenerate()}
                    disabled={status === 'generating'}
                 />
                 <button 
                    onClick={handleGenerate}
                    disabled={status === "generating" || (!prompt && !imageData)}
                    className="bg-blue-600 hover:bg-blue-500 text-white p-2.5 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-lg shadow-blue-600/20"
                 >
                     {status === 'generating' ? <Loader2 className="animate-spin" size={20} /> : <Play fill="currentColor" size={20} />}
                 </button>
             </div>

             {/* Tools Row */}
             <div className="flex items-center justify-between px-2 pt-2 border-t border-white/5">
                 <div className="flex items-center gap-2">
                     <button 
                        onClick={() => setShowDraw(true)}
                        className="flex items-center gap-2 px-3 py-1.5 hover:bg-white/10 rounded-lg text-xs text-gray-300 transition-colors"
                     >
                         <PenTool size={14} /> Sketch
                     </button>
                     <label className="flex items-center gap-2 px-3 py-1.5 hover:bg-white/10 rounded-lg text-xs text-gray-300 transition-colors cursor-pointer">
                         <Upload size={14} /> Upload Ref
                         <input type="file" accept="image/*" className="hidden" onChange={handleFileUpload} />
                     </label>
                 </div>
                 
                 {imageData && (
                     <div className="flex items-center gap-2 bg-white/10 px-2 py-1 rounded text-xs text-white">
                         <span className="max-w-[100px] truncate">Image Attached</span>
                         <button onClick={() => setImageData(null)} className="hover:text-red-400"><Trash2 size={12}/></button>
                     </div>
                 )}
             </div>

          </div>
          
          <div className="text-[10px] text-gray-600 font-medium">
             Supports export to Blender, Godot & Unreal
          </div>
      </div>

      {/* Modals */}
      {showDraw && (
          <DrawingPad 
            onExport={(data) => setImageData(data)} 
            onClose={() => setShowDraw(false)} 
          />
      )}

    </div>
  );
};

const root = createRoot(document.getElementById("root")!);
root.render(<App />);
