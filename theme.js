/*
 * theme.js
 * ------------------------------------------------------------------
 * Alterna entre modo claro e modo noturno e lembra a escolha.
 * Carregado no <head> (sem type="module") para aplicar o tema antes
 * da página aparecer e evitar o "piscar" de cor.
 *
 * Para começar seguindo o tema do computador na primeira visita, troque
 * 'light' por: (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
 */
(function () {
  var CHAVE = 'ids-tema';
  var raiz = document.documentElement;

  var ICONE_LUA =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
  var ICONE_SOL =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';

  function lerSalvo() {
    try { return localStorage.getItem(CHAVE); } catch (e) { return null; }
  }

  function salvar(valor) {
    try { localStorage.setItem(CHAVE, valor); } catch (e) { /* sem armazenamento: segue sem lembrar */ }
  }

  function aplicar(tema) {
    raiz.setAttribute('data-bs-theme', tema);
    atualizarBotao(tema);
  }

  function atualizarBotao(tema) {
    var botao = document.getElementById('btn-tema');
    if (!botao) return;
    var noturno = tema === 'dark';
    var rotulo = noturno ? 'Modo claro' : 'Modo noturno';
    document.getElementById('tema-icone').innerHTML = noturno ? ICONE_SOL : ICONE_LUA;
    document.getElementById('tema-rotulo').textContent = rotulo;
    botao.setAttribute('aria-label', noturno ? 'Ativar modo claro' : 'Ativar modo noturno');
  }

  var salvo = lerSalvo();
  aplicar(salvo === 'dark' || salvo === 'light' ? salvo : 'light');

  document.addEventListener('DOMContentLoaded', function () {
    var botao = document.getElementById('btn-tema');
    atualizarBotao(raiz.getAttribute('data-bs-theme'));
    if (!botao) return;
    botao.addEventListener('click', function () {
      var novo = raiz.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
      salvar(novo);
      aplicar(novo);
    });
  });
})();
