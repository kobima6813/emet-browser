"use strict";
/*
 * jsdom 31 follows Location as soon as it sees the headers, but updates the
 * cookie jar in onResponseEnd. A streamed redirect can therefore lose a login
 * cookie on the next hop, or overwrite a newer cookie when the old body ends.
 *
 * A redirect's body isn't exposed to the page. Give jsdom an empty body for
 * that hop so its own credential checks and cookie jar run before it follows
 * Location. The transport and network log still drain and count the real body.
 * No second request, cookie parsing, or redirect loop of our own.
 */
function redirectCookies(dispatch) {
  return (opts, handler) => {
    const omit = opts.opaque?.emetOmitCookies;
    if (omit && opts.headers.Cookie) {
      const headers = { ...opts.headers };
      delete headers.Cookie;
      opts = { ...opts, headers };
    }
    let discarded = false;
    return dispatch(opts, {
      ...handler,
      onResponseStart(controller, status, headers, message) {
        if (omit && headers["set-cookie"]) {
          headers = { ...headers };
          delete headers["set-cookie"];
        }
        const result = handler.onResponseStart(controller, status, headers, message);
        if (!controller.aborted && status >= 300 && status < 400 && headers.location) {
          discarded = true;
          handler.onResponseEnd(controller, {});
        }
        return result;
      },
      onResponseData(controller, chunk) {
        if (!discarded) return handler.onResponseData(controller, chunk);
      },
      onResponseEnd(controller, trailers) {
        if (!discarded) return handler.onResponseEnd(controller, trailers);
      },
      onResponseError(controller, error) {
        if (!discarded) return handler.onResponseError(controller, error);
      },
    });
  };
}
module.exports = { redirectCookies };
