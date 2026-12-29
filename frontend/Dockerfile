# Keep the image aligned with the independently verified archive/base contract.
FROM nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7
ARG VERSION
ARG REVISION
ARG SOURCE_DATE_EPOCH
ARG API_PORT=9090
LABEL org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION"
RUN test -n "$VERSION" && \
    printf '%s\n' "$VERSION" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-((0|[1-9][0-9]*)|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(\.((0|[1-9][0-9]*)|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$' || \
      { printf '%s\n' 'VERSION must be valid SemVer' >&2; exit 1; }
RUN case "$REVISION" in *[!0-9a-f]*) false ;; esac && \
    test "${#REVISION}" -eq 40 || \
      { printf '%s\n' 'revision must be 40 lowercase hexadecimal characters' >&2; exit 1; }
RUN case "$SOURCE_DATE_EPOCH" in ''|*[!0-9]*) \
      printf '%s\n' 'SOURCE_DATE_EPOCH must be a non-empty decimal integer' >&2; exit 1 ;; \
    esac
RUN rm -rf /usr/share/nginx/html/* /usr/share/nginx/html/.[!.]* /usr/share/nginx/html/..?*
COPY nginx.conf /etc/nginx/nginx.conf
COPY index.html styles.css app.js lexicon.js diagnostics.js ip-context-view.js ip-labels.js tls-inventory.js ui-helpers.js common-prefix.js state.js topology-model.js topology-renderer.js geo-map.js topology-presentation.js topology-visualizer.js /usr/share/nginx/html/
# Compose can customize the development port; the release default is byte-preserving.
RUN case "$API_PORT" in ''|0*|*[!0-9]*) \
      printf '%s\n' 'API_PORT must be an integer from 1 to 65535 (no leading zeros)' >&2; exit 1 ;; \
    esac && \
    { test "${#API_PORT}" -le 5 && test "$API_PORT" -le 65535; } || \
      { printf '%s\n' 'API_PORT must be an integer from 1 to 65535 (no leading zeros)' >&2; exit 1; }
RUN if [ "$API_PORT" != 9090 ]; then \
      sed -i "s|value=\"http://localhost:9090\"|value=\"http://localhost:$API_PORT\"|" /usr/share/nginx/html/index.html; \
    fi
RUN cd /usr/share/nginx/html && \
    sha256sum app.js common-prefix.js index.html lexicon.js diagnostics.js ip-context-view.js ip-labels.js tls-inventory.js ui-helpers.js state.js styles.css topology-model.js topology-renderer.js geo-map.js topology-presentation.js topology-visualizer.js | sort -k2 > .checknetwork-assets.sha256 && \
    touch -d "@$SOURCE_DATE_EPOCH" /etc/nginx/nginx.conf . .checknetwork-assets.sha256 \
      app.js common-prefix.js index.html lexicon.js diagnostics.js ip-context-view.js ip-labels.js tls-inventory.js ui-helpers.js state.js styles.css topology-model.js topology-renderer.js geo-map.js topology-presentation.js topology-visualizer.js
EXPOSE 80
