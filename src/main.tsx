import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";

// Excalidraw is loaded only on the private canvas route. Point its lazy font
// loader at the bundled assets before that route is imported.
window.EXCALIDRAW_ASSET_PATH = `${import.meta.env.BASE_URL}excalidraw-assets/`;

createRoot(document.getElementById("root")!).render(<App />);
