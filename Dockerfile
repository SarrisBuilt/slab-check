FROM node:24-slim
WORKDIR /app
COPY package.json LICENSE ./
COPY src/ ./src/
COPY public/ ./public/
# Readable for the node user, whatever the umask of the machine this was cloned on.
RUN chmod -R a+rX /app && mkdir -p /app/data && chown node:node /app/data
ENV DATA_DIR=/app/data HOST=0.0.0.0 PORT=3034
USER node
VOLUME /app/data
EXPOSE 3034
CMD ["node", "src/server.mjs"]
