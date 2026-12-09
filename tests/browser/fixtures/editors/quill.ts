import Quill from "quill";
import "quill/dist/quill.snow.css";
const quill = new Quill("#editor", { theme: "snow" });
quill.setText("Status update for the team.\n");
(window as any).editorModelText = () => quill.getText().replace(/\n$/, "");
(window as any).editorName = `Quill ${(Quill as any).version ?? ""}`;
document.body.dataset.editorReady = "1";
