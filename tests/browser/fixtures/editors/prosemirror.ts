import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { DOMParser } from "prosemirror-model";
import { schema } from "prosemirror-schema-basic";
import { exampleSetup } from "prosemirror-example-setup";
import "prosemirror-view/style/prosemirror.css";
const content = document.createElement("div");
content.innerHTML = "<p>Status update for the team.</p>";
const view = new EditorView(document.querySelector("#editor"), {
  state: EditorState.create({ doc: DOMParser.fromSchema(schema).parse(content), plugins: exampleSetup({ schema, menuBar: false }) }),
});
(window as any).editorModelText = () => {
  const out: string[] = [];
  view.state.doc.forEach((n) => out.push(n.textContent));
  return out.join("\n");
};
document.body.dataset.editorReady = "1";
