FROM node:26-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY openapi.yaml asyncapi.yaml ./

EXPOSE 3002
CMD ["npm", "start"]
