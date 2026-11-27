FROM --platform=linux/amd64 775495797/easyaccounts-nginx@sha256:657850b66fd4dffe17d444871eb9654e593af1f3a249ac1df452b35044ed3a97 AS upstream
FROM nginx:stable-alpine
COPY --from=upstream /usr/share/nginx/html/ /usr/share/nginx/html/
COPY cloud/nginx.conf /etc/nginx/conf.d/default.conf
