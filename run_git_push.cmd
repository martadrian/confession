@echo off
set GIT="C:\Program Files\Git\cmd\git.exe"

echo Setting git identity...
%GIT% config --global user.email "chigoziemartins00@gmail.com"
%GIT% config --global user.name "martadrian"

echo Initializing repo...
%GIT% init

echo Adding files...
%GIT% add .

echo Committing...
%GIT% commit -m "initial commit"

echo Setting branch...
%GIT% branch -M main

echo Adding remote...
%GIT% remote remove origin 2>nul
%GIT% remote add origin https://github.com/martadrian/confession.git

echo Pushing...
%GIT% push -u origin main

echo Done.
