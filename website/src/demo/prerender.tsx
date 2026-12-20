import { renderToString } from "react-dom/server";
import { Preview } from "./index";

export function renderTrial() {
  return renderToString(<Preview toast={() => {}} />);
}
