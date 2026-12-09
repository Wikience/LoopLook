const { createSession, computeCell } = require("./session");
let session;
self.onmessage = ({ data: { id, action, input } }) => {
  try {
    let result;
    if (action === "cell") result = computeCell(input);
    else if (action === "start") {
      session = createSession(input);
      result = session.snapshot();
    } else if (action === "action" && session)
      result = session.act(input.action, input.tile);
    else throw new Error("Reset to start a construction session");
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: error.message });
  }
};

// (c) U. F. Onyekwelu, R.A. Rodriges Zalipynis
