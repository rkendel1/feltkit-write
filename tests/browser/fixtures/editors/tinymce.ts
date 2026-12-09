// TinyMCE loads its theme, skin and plugins from base_url at run time; the test server serves node_modules/tinymce there.
declare const tinymce: any;
const mode = new URLSearchParams(location.search).get("mode") === "inline" ? "inline" : "iframe";
const [editor] = await tinymce.init({
  selector: "#editor",
  license_key: "gpl",
  base_url: "/editors/build/tinymce",
  suffix: ".min",
  inline: mode === "inline",
  menubar: false,
  plugins: [],
  toolbar: "undo redo | bold italic",
  promotion: false,
  branding: false,
  height: 300,
});
editor.setContent("<p>Status update for the team.</p>");
editor.undoManager.clear();
(window as any).editorModelText = () => editor.getContent({ format: "text" }).replace(/\n\n/g, "\n");
document.body.dataset.editorReady = "1";
