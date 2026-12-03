"""Reutiliza uma conexão de leitura entre snapshots curtos."""


class SessaoLeitura:
    def __init__(self, conectar):
        self.conectar = conectar
        self.conexao = None

    def abrir(self):
        if self.conexao is None:
            self.conexao = self.conectar()
        return self.conexao

    def close(self):
        conexao, self.conexao = self.conexao, None
        if conexao is not None:
            conexao.close()
