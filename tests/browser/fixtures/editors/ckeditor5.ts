import { ClassicEditor, Essentials, Paragraph, Bold, Italic, Undo } from "ckeditor5";
import "ckeditor5/ckeditor5.css";
const editor = await ClassicEditor.create(document.querySelector("#editor") as HTMLElement, {
  licenseKey: "GPL",
  plugins: [Essentials, Paragraph, Bold, Italic, Undo],
  toolbar: ["undo", "redo", "|", "bold", "italic"],
  initialData: "<p>Status update for the team.</p>",
});
(window as any).editorModelText = () => {
  const root = editor.model.document.getRoot()!;
  const out: string[] = [];
  for (const block of root.getChildren() as any) {
    let t = "";
    for (const item of editor.model.createRangeIn(block).getItems() as any) if (item.is("$textProxy")) t += item.data;
    out.push(t);
  }
  return out.join("\n");
};
document.body.dataset.editorReady = "1";
