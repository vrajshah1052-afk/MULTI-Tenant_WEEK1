#!/bin/sh
set -e
mongosh --quiet --eval "
  try {
    rs.status();
  } catch (err) {
    rs.initiate({
      _id: 'rs0',
      members: [{ _id: 0, host: 'mongo:27017' }]
    });
  }
" || true
