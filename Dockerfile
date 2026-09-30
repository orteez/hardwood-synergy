# Static site: nginx serves the pages, css/, js/ and img/ as-is (no build step).
FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY index.html about.html 404.html robots.txt sitemap.xml manifest.webmanifest /usr/share/nginx/html/
COPY css /usr/share/nginx/html/css
COPY js /usr/share/nginx/html/js
COPY img /usr/share/nginx/html/img

# Stamp the commit into the footer (the deploy workflow passes GIT_SHA).
ARG GIT_SHA=dev
RUN sed -i "s/commit: \"dev\"/commit: \"${GIT_SHA}\"/" /usr/share/nginx/html/js/version.js

# Fail the build, not the deploy, if the nginx config is broken.
RUN nginx -t

EXPOSE 8080
